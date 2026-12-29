import type { StorageAdapter, StoredQueueItem } from "../types.js";

export class MemoryStorageAdapter implements StorageAdapter {
  public readonly name = "memory-storage";
  private readonly items = new Map<string, StoredQueueItem>();

  async list(): Promise<StoredQueueItem[]> {
    return Array.from(this.items.values())
      .sort((a, b) => a.enqueued_at - b.enqueued_at)
      .map((item) => structuredClone(item));
  }

  async put(item: StoredQueueItem): Promise<void> {
    this.items.set(item.report_id, structuredClone(item));
  }

  async remove(report_id: string): Promise<void> {
    this.items.delete(report_id);
  }

  async clear(): Promise<void> {
    this.items.clear();
  }
}
