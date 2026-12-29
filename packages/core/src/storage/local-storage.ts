import { LOCAL_STORAGE_SALT_KEY, type StorageLike } from "../privacy/salt-storage.js";
import type { LocalStorageAdapterOptions, StorageAdapter, StoredQueueItem } from "../types.js";

export const DEFAULT_LOCAL_STORAGE_QUEUE_KEY = "__report_any_queue_v1__";

function isValidStoredQueueItem(value: unknown): value is StoredQueueItem {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return false;
  }
  const item = value as Record<string, unknown>;
  return (
    typeof item.report_id === "string" &&
    item.report_id.length > 0 &&
    item.report !== null &&
    typeof item.report === "object" &&
    !Array.isArray(item.report) &&
    typeof item.attempts === "number" &&
    Number.isInteger(item.attempts) &&
    item.attempts >= 0 &&
    typeof item.enqueued_at === "number" &&
    Number.isFinite(item.enqueued_at) &&
    typeof item.next_attempt_at === "number" &&
    Number.isFinite(item.next_attempt_at) &&
    typeof item.byte_size === "number" &&
    Number.isFinite(item.byte_size) &&
    item.byte_size >= 0
  );
}

export class LocalStorageAdapter implements StorageAdapter {
  public readonly name = "local-storage";
  private readonly storage: StorageLike;
  private readonly key: string;

  constructor(options: LocalStorageAdapterOptions = {}) {
    const key = options.key ?? DEFAULT_LOCAL_STORAGE_QUEUE_KEY;
    if (key.length === 0) {
      throw new Error("LocalStorageAdapter key must not be empty");
    }
    if (key === LOCAL_STORAGE_SALT_KEY) {
      throw new Error("LocalStorageAdapter key must not collide with salt storage key");
    }

    const resolved =
      options.storage ??
      (typeof globalThis.localStorage !== "undefined" ? globalThis.localStorage : null);
    if (!resolved) {
      throw new Error("LocalStorageAdapter requires a localStorage-compatible backend");
    }

    this.storage = resolved;
    this.key = key;
  }

  private readAll(): StoredQueueItem[] {
    const raw = this.storage.getItem(this.key);
    if (raw === null) {
      return [];
    }
    try {
      const parsed: unknown = JSON.parse(raw);
      if (!Array.isArray(parsed)) {
        return [];
      }
      return parsed
        .filter(isValidStoredQueueItem)
        .sort((a, b) => a.enqueued_at - b.enqueued_at);
    } catch {
      return [];
    }
  }

  private writeAll(items: StoredQueueItem[]): void {
    if (items.length === 0) {
      this.storage.removeItem(this.key);
      return;
    }
    const sorted = [...items].sort((a, b) => a.enqueued_at - b.enqueued_at);
    this.storage.setItem(this.key, JSON.stringify(sorted));
  }

  async list(): Promise<StoredQueueItem[]> {
    return this.readAll().map((item) => structuredClone(item));
  }

  async put(item: StoredQueueItem): Promise<void> {
    const items = this.readAll();
    const cloned = structuredClone(item);
    const existingIndex = items.findIndex((entry) => entry.report_id === cloned.report_id);
    if (existingIndex >= 0) {
      items[existingIndex] = cloned;
    } else {
      items.push(cloned);
    }
    this.writeAll(items);
  }

  async remove(report_id: string): Promise<void> {
    const items = this.readAll();
    const filtered = items.filter((entry) => entry.report_id !== report_id);
    if (filtered.length !== items.length) {
      this.writeAll(filtered);
    }
  }

  async clear(): Promise<void> {
    this.storage.removeItem(this.key);
  }
}
