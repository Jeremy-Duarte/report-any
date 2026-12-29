import type {
  IDBDatabaseLike,
  IDBFactoryLike,
  IDBTransactionLike,
  IndexedDbStorageAdapterOptions,
  StorageAdapter,
  StoredQueueItem,
} from "../types.js";

export const DEFAULT_INDEXEDDB_NAME = "__report_any_queue_db_v1__";
export const DEFAULT_INDEXEDDB_STORE = "report_queue";

function toError(cause: unknown, fallbackMessage: string): Error {
  if (cause instanceof Error) {
    return cause;
  }
  return new Error(cause !== undefined && cause !== null ? String(cause) : fallbackMessage);
}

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

function waitForTransaction(tx: IDBTransactionLike, errorLabel: string): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    let settled = false;
    const finish = (err?: Error) => {
      if (settled) {
        return;
      }
      settled = true;
      if (err) {
        reject(err);
      } else {
        resolve();
      }
    };

    tx.oncomplete = () => finish();
    tx.onerror = () => finish(toError(tx.error, errorLabel));
    tx.onabort = () => finish(toError(tx.error, `${errorLabel} (aborted)`));
  });
}

export class IndexedDbStorageAdapter implements StorageAdapter {
  public readonly name = "indexeddb-storage";
  private readonly factory: IDBFactoryLike;
  private readonly dbName: string;
  private readonly storeName: string;
  private readonly version: number;
  private dbPromise: Promise<IDBDatabaseLike> | null = null;

  constructor(options: IndexedDbStorageAdapterOptions = {}) {
    const resolvedFactory =
      options.indexedDB ??
      (typeof globalThis.indexedDB !== "undefined" ? globalThis.indexedDB : null);

    if (!resolvedFactory) {
      throw new Error("IndexedDbStorageAdapter requires an IDBFactory-compatible backend");
    }

    this.factory = resolvedFactory as unknown as IDBFactoryLike;
    this.dbName = options.dbName ?? DEFAULT_INDEXEDDB_NAME;
    this.storeName = options.storeName ?? DEFAULT_INDEXEDDB_STORE;
    this.version = options.version ?? 1;

    if (this.dbName.length === 0) {
      throw new Error("IndexedDbStorageAdapter dbName must not be empty");
    }
    if (this.storeName.length === 0) {
      throw new Error("IndexedDbStorageAdapter storeName must not be empty");
    }
    if (!Number.isInteger(this.version) || this.version < 1) {
      throw new RangeError("IndexedDbStorageAdapter version must be a positive integer");
    }
  }

  private openDb(): Promise<IDBDatabaseLike> {
    if (this.dbPromise !== null) {
      return this.dbPromise;
    }

    const promise = new Promise<IDBDatabaseLike>((resolve, reject) => {
      const request = this.factory.open(this.dbName, this.version);

      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains(this.storeName)) {
          db.createObjectStore(this.storeName, { keyPath: "report_id" });
        }
      };

      request.onsuccess = () => {
        resolve(request.result);
      };

      request.onerror = () => {
        reject(toError(request.error, `Failed to open IndexedDB database "${this.dbName}"`));
      };
    });

    this.dbPromise = promise.catch((err) => {
      this.dbPromise = null;
      throw err;
    });

    return this.dbPromise;
  }

  async list(): Promise<StoredQueueItem[]> {
    const db = await this.openDb();
    return new Promise<StoredQueueItem[]>((resolve, reject) => {
      const tx = db.transaction(this.storeName, "readonly");
      const store = tx.objectStore(this.storeName);
      const request = store.getAll();

      request.onsuccess = () => {
        const raw = Array.isArray(request.result) ? request.result : [];
        const items = raw
          .filter(isValidStoredQueueItem)
          .sort((a, b) => a.enqueued_at - b.enqueued_at)
          .map((item) => structuredClone(item));
        resolve(items);
      };

      request.onerror = () => {
        reject(toError(request.error, "Failed to read items from IndexedDB"));
      };

      tx.onerror = () => {
        reject(toError(tx.error, "IndexedDB read transaction failed"));
      };

      tx.onabort = () => {
        reject(toError(tx.error, "IndexedDB read transaction aborted"));
      };
    });
  }

  async put(item: StoredQueueItem): Promise<void> {
    const db = await this.openDb();
    const tx = db.transaction(this.storeName, "readwrite");
    const store = tx.objectStore(this.storeName);
    const done = waitForTransaction(tx, "IndexedDB put transaction failed");
    const request = store.put(structuredClone(item));
    const reqDone = new Promise<void>((resolve, reject) => {
      request.onsuccess = () => resolve();
      request.onerror = () => reject(toError(request.error, "Failed to put item in IndexedDB"));
    });
    await Promise.all([reqDone, done]);
  }

  async remove(report_id: string): Promise<void> {
    const db = await this.openDb();
    const tx = db.transaction(this.storeName, "readwrite");
    const store = tx.objectStore(this.storeName);
    const done = waitForTransaction(tx, "IndexedDB remove transaction failed");
    const request = store.delete(report_id);
    const reqDone = new Promise<void>((resolve, reject) => {
      request.onsuccess = () => resolve();
      request.onerror = () => reject(toError(request.error, "Failed to remove item from IndexedDB"));
    });
    await Promise.all([reqDone, done]);
  }

  async clear(): Promise<void> {
    const db = await this.openDb();
    const tx = db.transaction(this.storeName, "readwrite");
    const store = tx.objectStore(this.storeName);
    const done = waitForTransaction(tx, "IndexedDB clear transaction failed");
    const request = store.clear();
    const reqDone = new Promise<void>((resolve, reject) => {
      request.onsuccess = () => resolve();
      request.onerror = () => reject(toError(request.error, "Failed to clear IndexedDB store"));
    });
    await Promise.all([reqDone, done]);
  }

  async close(): Promise<void> {
    if (this.dbPromise === null) {
      return;
    }
    const pending = this.dbPromise;
    this.dbPromise = null;
    try {
      const db = await pending;
      db.close();
    } catch {
      // Opening failed; nothing to close.
    }
  }
}
