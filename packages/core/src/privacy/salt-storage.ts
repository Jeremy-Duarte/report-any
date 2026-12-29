import { bytesToHex } from "../crypto/hmac.js";
import type { SaltRecord, SaltStorageAdapter } from "../types.js";

export const DEFAULT_SALT_ROTATION_DAYS = 90;
export const LOCAL_STORAGE_SALT_KEY = "__report_any_salt_v1__";
const MS_PER_DAY = 24 * 60 * 60 * 1000;
const SALT_HEX_RE = /^[0-9a-f]{64}$/;

export function formatSaltEpoch(timestampMs: number, sequence = 1): string {
  const date = new Date(timestampMs);
  const year = date.getUTCFullYear();
  const quarter = Math.floor(date.getUTCMonth() / 3) + 1;
  return `${year}-Q${quarter}-r${sequence}`;
}

export function generateSaltRecord(nowMs: number = Date.now(), sequence = 1): SaltRecord {
  const bytes = new Uint8Array(32);
  globalThis.crypto.getRandomValues(bytes);
  return {
    salt_hex: bytesToHex(bytes),
    epoch: formatSaltEpoch(nowMs, sequence),
    created_at_ms: nowMs,
  };
}

export function isSaltExpired(
  record: SaltRecord,
  rotationIntervalDays: number | "session",
  nowMs: number = Date.now(),
): boolean {
  if (rotationIntervalDays === "session") {
    return false;
  }
  const maxAgeMs = rotationIntervalDays * MS_PER_DAY;
  return nowMs - record.created_at_ms >= maxAgeMs;
}

function isValidSaltRecord(value: unknown): value is SaltRecord {
  if (value === null || typeof value !== "object") {
    return false;
  }
  const rec = value as Record<string, unknown>;
  return (
    typeof rec.salt_hex === "string" &&
    SALT_HEX_RE.test(rec.salt_hex) &&
    typeof rec.epoch === "string" &&
    rec.epoch.length >= 1 &&
    rec.epoch.length <= 32 &&
    typeof rec.created_at_ms === "number" &&
    Number.isFinite(rec.created_at_ms) &&
    rec.created_at_ms >= 0
  );
}

export class MemorySaltAdapter implements SaltStorageAdapter {
  public readonly name = "memory-salt";
  private record: SaltRecord | null = null;

  async load(): Promise<SaltRecord | null> {
    return this.record ? { ...this.record } : null;
  }

  async save(record: SaltRecord): Promise<void> {
    if (!isValidSaltRecord(record)) {
      throw new Error("Invalid SaltRecord");
    }
    this.record = { ...record };
  }

  async clear(): Promise<void> {
    this.record = null;
  }
}

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export class LocalStorageSaltAdapter implements SaltStorageAdapter {
  public readonly name = "local-storage-salt";
  private readonly key: string;
  private readonly storage: StorageLike;

  constructor(storage?: StorageLike, key: string = LOCAL_STORAGE_SALT_KEY) {
    const resolved =
      storage ?? (typeof globalThis.localStorage !== "undefined" ? globalThis.localStorage : null);
    if (!resolved) {
      throw new Error("LocalStorageSaltAdapter requires a localStorage-compatible backend");
    }
    this.storage = resolved;
    this.key = key;
  }

  async load(): Promise<SaltRecord | null> {
    const raw = this.storage.getItem(this.key);
    if (raw === null) {
      return null;
    }
    try {
      const parsed: unknown = JSON.parse(raw);
      return isValidSaltRecord(parsed) ? { ...parsed } : null;
    } catch {
      return null;
    }
  }

  async save(record: SaltRecord): Promise<void> {
    if (!isValidSaltRecord(record)) {
      throw new Error("Invalid SaltRecord");
    }
    this.storage.setItem(this.key, JSON.stringify(record));
  }

  async clear(): Promise<void> {
    this.storage.removeItem(this.key);
  }
}
