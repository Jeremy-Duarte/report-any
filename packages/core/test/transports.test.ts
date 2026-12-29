import assert from "node:assert/strict";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { describe, it } from "node:test";
import { signWebhookPayload, timingSafeEqualHex, utf8Encode } from "../src/crypto/hmac.js";
import { ScrubberFailureError } from "../src/privacy/invariants.js";
import { LOCAL_STORAGE_SALT_KEY, type StorageLike } from "../src/privacy/salt-storage.js";
import {
  IndexedDbStorageAdapter,
  DEFAULT_INDEXEDDB_STORE,
} from "../src/storage/indexeddb-storage.js";
import {
  LocalStorageAdapter,
  DEFAULT_LOCAL_STORAGE_QUEUE_KEY,
} from "../src/storage/local-storage.js";
import { MemoryStorageAdapter } from "../src/storage/memory-storage.js";
import { ConsoleTransport } from "../src/transports/console.js";
import { HttpWebhookTransport } from "../src/transports/http-webhook.js";
import { OfflineStorageTransport } from "../src/transports/offline-storage.js";
import type {
  IDBDatabaseLike,
  IDBFactoryLike,
  IDBObjectStoreLike,
  IDBOpenDBRequestLike,
  IDBRequestLike,
  IDBTransactionLike,
  ReportV1,
  ScrubberPlugin,
  TransportAdapter,
} from "../src/types.js";

function sampleReport(idSuffix = "000000000001"): ReportV1 {
  return {
    schema_version: "1.0",
    report_id: `01950f4c-2a6e-7c3d-9b1f-${idSuffix}`,
    created_at: "2026-12-28T21:15:00.000Z",
    category: "checkout.payment_failed",
    app: { name: "transport-test", version: "1.0.0", platform: "node" },
    breadcrumbs: [
      {
        seq: 1,
        ts: "2026-12-28T21:14:58.000Z",
        type: "ui",
        action: "click",
        target_key: "checkout.pay_btn",
        target_source: "data-ra-key",
        meta: { business_step: "confirm" },
      },
    ],
    environment: { runtime: "node", route: "/orders/:id/pay" },
    error: {
      name: "NetworkError",
      message: "Upstream gateway timeout",
    },
    error_fingerprint: "9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08",
    metadata: {
      merchant_tier: "enterprise",
      retryCount: 2,
    },
    privacy: {
      mode: "key-only",
      scrubber_version: "1.0.0",
      redaction_count: 0,
    },
  };
}

function createMemoryStorageLike(): StorageLike & { raw: Map<string, string> } {
  const raw = new Map<string, string>();
  return {
    raw,
    getItem(key: string): string | null {
      return raw.get(key) ?? null;
    },
    setItem(key: string, value: string): void {
      raw.set(key, value);
    },
    removeItem(key: string): void {
      raw.delete(key);
    },
  };
}

function createMockIdbFactory(): IDBFactoryLike {
  const stores = new Map<string, Map<string, unknown>>();

  function makeRequest<T>(executor: () => T): IDBRequestLike<T> {
    const req: IDBRequestLike<T> = {
      result: undefined as T,
      error: null,
      onsuccess: null,
      onerror: null,
    };
    queueMicrotask(() => {
      try {
        req.result = executor();
        req.onsuccess?.({});
      } catch (err) {
        req.error = err;
        req.onerror?.({});
      }
    });
    return req;
  }

  return {
    open(_name: string, _version?: number): IDBOpenDBRequestLike {
      const openReq: IDBOpenDBRequestLike = {
        result: undefined as unknown as IDBDatabaseLike,
        error: null,
        onsuccess: null,
        onerror: null,
        onupgradeneeded: null,
      };

      const db: IDBDatabaseLike = {
        objectStoreNames: {
          contains(storeName: string): boolean {
            return stores.has(storeName);
          },
        },
        createObjectStore(storeName: string): IDBObjectStoreLike {
          if (!stores.has(storeName)) {
            stores.set(storeName, new Map<string, unknown>());
          }
          return makeStore(stores.get(storeName)!);
        },
        transaction(storeName: string): IDBTransactionLike {
          const storeMap = stores.get(storeName);
          if (!storeMap) {
            throw new Error(`Object store "${storeName}" does not exist`);
          }
          const tx: IDBTransactionLike = {
            oncomplete: null,
            onerror: null,
            onabort: null,
            error: null,
            objectStore() {
              return makeStore(storeMap, () => {
                queueMicrotask(() => {
                  tx.oncomplete?.({});
                });
              });
            },
          };
          return tx;
        },
        close(): void {
          // no-op
        },
      };

      function makeStore(
        storeMap: Map<string, unknown>,
        onWriteDone?: () => void,
      ): IDBObjectStoreLike {
        return {
          put(value: unknown) {
            return makeRequest(() => {
              const rec = value as { report_id: string };
              storeMap.set(rec.report_id, structuredClone(value));
              onWriteDone?.();
              return rec.report_id;
            });
          },
          delete(key: string) {
            return makeRequest(() => {
              storeMap.delete(key);
              onWriteDone?.();
              return undefined;
            });
          },
          clear() {
            return makeRequest(() => {
              storeMap.clear();
              onWriteDone?.();
              return undefined;
            });
          },
          getAll() {
            return makeRequest(() =>
              Array.from(storeMap.values()).map((entry) => structuredClone(entry)),
            );
          },
        };
      }

      queueMicrotask(() => {
        openReq.result = db;
        openReq.onupgradeneeded?.({});
        openReq.onsuccess?.({});
      });

      return openReq;
    },
  };
}

async function withHttpServer(
  handler: (req: IncomingMessage, res: ServerResponse, rawBody: Buffer) => void | Promise<void>,
  run: (baseUrl: string) => Promise<void>,
): Promise<void> {
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      void Promise.resolve(handler(req, res, Buffer.concat(chunks))).catch((err) => {
        res.writeHead(500).end(String(err));
      });
    });
  });

  await new Promise<void>((resolve, reject) => {
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => resolve());
  });

  const addr = server.address();
  assert.ok(addr && typeof addr !== "string");
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  try {
    await run(baseUrl);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

describe("HttpWebhookTransport (real node:http)", () => {
  it("sends snake_case and camelCase payloads with HMAC-SHA256, anti-replay, and parses ticket_ref", async () => {
    const secret = utf8Encode("webhook-test-secret-0123456789");
    const fixedNowMs = 1_766_974_500_000;
    const received: Array<{
      naming: string;
      keyId: string;
      timestamp: number;
      signature: string;
      sigValid: boolean;
      body: Record<string, unknown>;
    }> = [];

    await withHttpServer(
      async (req, res, rawBody) => {
        const reportId = String(req.headers["x-report-any-id"] ?? "");
        const timestamp = Number(req.headers["x-report-any-timestamp"] ?? "0");
        const signature = String(req.headers["x-report-any-signature"] ?? "");
        const naming = String(req.headers["x-report-any-naming"] ?? "");
        const keyId = String(req.headers["x-report-any-key-id"] ?? "");

        const expected = await signWebhookPayload(
          secret,
          timestamp,
          reportId,
          new Uint8Array(rawBody),
        );
        const sigValid = timingSafeEqualHex(
          signature.startsWith("v1=") ? signature.slice(3) : "",
          expected.slice(3),
        );

        // Anti-replay window check (300s).
        const serverNowSec = Math.floor(fixedNowMs / 1000);
        if (!sigValid || Math.abs(serverNowSec - timestamp) > 300) {
          res.writeHead(401, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ error: "unauthorized_or_replayed" }));
          return;
        }

        const body = JSON.parse(rawBody.toString("utf8")) as Record<string, unknown>;
        received.push({ naming, keyId, timestamp, signature, sigValid, body });

        if (naming === "camelCase") {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(
            JSON.stringify({
              ticketRef: {
                provider: "control-room",
                id: "CR-202",
                linkedAt: "2026-12-28T21:16:00Z",
                status: "triaged",
              },
            }),
          );
          return;
        }

        res.writeHead(201, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            ticket_ref: {
              provider: "github",
              id: "Jeremy-Duarte/report-any#3",
              url: "https://github.com/Jeremy-Duarte/report-any/issues/3",
              status: "open",
            },
          }),
        );
      },
      async (baseUrl) => {
        const snakeTransport = new HttpWebhookTransport({
          endpoint: `${baseUrl}/hook`,
          hmac: { secret, key_id: "key-v1" },
          serialization: { naming_convention: "snake_case", transform_custom_keys: false },
          headers: {
            "X-Custom": "ok",
            "X-Report-Any-Signature": "spoofed-must-be-ignored",
          },
          now: () => fixedNowMs,
        });

        const snakeRes = await snakeTransport.send(sampleReport("000000000001"), {
          idempotency_key: "01950f4c-2a6e-7c3d-9b1f-000000000001",
          attempt: 1,
        });
        assert.equal(snakeRes.ok, true);
        assert.equal(snakeRes.status_code, 201);
        assert.equal(snakeRes.retryable, false);
        assert.deepEqual(snakeRes.ticket_ref, {
          provider: "github",
          id: "Jeremy-Duarte/report-any#3",
          url: "https://github.com/Jeremy-Duarte/report-any/issues/3",
          status: "open",
        });

        const camelTransport = new HttpWebhookTransport({
          endpoint: `${baseUrl}/hook`,
          hmac: { secret, key_id: "key-v2" },
          serialization: { naming_convention: "camelCase", transform_custom_keys: false },
          now: () => fixedNowMs,
        });

        const camelRes = await camelTransport.send(sampleReport("000000000002"), {
          idempotency_key: "01950f4c-2a6e-7c3d-9b1f-000000000002",
          attempt: 1,
        });
        assert.equal(camelRes.ok, true);
        assert.equal(camelRes.ticket_ref?.provider, "control-room");
        assert.equal(camelRes.ticket_ref?.id, "CR-202");
        assert.equal(camelRes.ticket_ref?.linked_at, "2026-12-28T21:16:00Z");

        // Expired timestamp (> 300s skew) rejected by receiver anti-replay check as non-retryable 401.
        const staleTransport = new HttpWebhookTransport({
          endpoint: `${baseUrl}/hook`,
          hmac: { secret, key_id: "key-v2" },
          now: () => fixedNowMs - 600_000,
        });
        const staleRes = await staleTransport.send(sampleReport("000000000003"), {
          idempotency_key: "01950f4c-2a6e-7c3d-9b1f-000000000003",
          attempt: 1,
        });
        assert.equal(staleRes.ok, false);
        assert.equal(staleRes.status_code, 401);
        assert.equal(staleRes.retryable, false);
      },
    );

    assert.equal(received.length, 2);
    assert.equal(received[0]?.naming, "snake_case");
    assert.equal(received[0]?.keyId, "key-v1");
    assert.equal(received[0]?.sigValid, true);
    assert.ok("error_fingerprint" in (received[0]?.body ?? {}));

    assert.equal(received[1]?.naming, "camelCase");
    assert.equal(received[1]?.keyId, "key-v2");
    assert.equal(received[1]?.sigValid, true);
    assert.ok("errorFingerprint" in (received[1]?.body ?? {}));
    // Custom business keys preserved when transform_custom_keys: false.
    const camelMeta = received[1]?.body.metadata as Record<string, unknown>;
    assert.equal(camelMeta.merchant_tier, "enterprise");
    assert.equal(camelMeta.retryCount, 2);
  });

  it("maps 408/429/5xx/timeout to retryable and other 4xx to non-retryable", async () => {
    await withHttpServer(
      async (req, res) => {
        if (req.url === "/slow") {
          setTimeout(() => {
            if (!res.writableEnded) {
              res.writeHead(200).end("{}");
            }
          }, 250);
          return;
        }
        const status = Number((req.url ?? "/500").slice(1));
        res.writeHead(status, { "Content-Type": "application/json" });
        res.end("{}");
      },
      async (baseUrl) => {
        for (const retryableStatus of [408, 429, 500, 502, 503]) {
          const t = new HttpWebhookTransport({ endpoint: `${baseUrl}/${retryableStatus}` });
          const r = await t.send(sampleReport(), { idempotency_key: "id", attempt: 1 });
          assert.equal(r.ok, false);
          assert.equal(r.status_code, retryableStatus);
          assert.equal(r.retryable, true);
        }

        for (const nonRetryableStatus of [400, 401, 403, 404, 422]) {
          const t = new HttpWebhookTransport({ endpoint: `${baseUrl}/${nonRetryableStatus}` });
          const r = await t.send(sampleReport(), { idempotency_key: "id", attempt: 1 });
          assert.equal(r.ok, false);
          assert.equal(r.status_code, nonRetryableStatus);
          assert.equal(r.retryable, false);
        }

        const timeoutTransport = new HttpWebhookTransport({
          endpoint: `${baseUrl}/slow`,
          timeout_ms: 40,
        });
        const timeoutRes = await timeoutTransport.send(sampleReport(), {
          idempotency_key: "id",
          attempt: 1,
        });
        assert.equal(timeoutRes.ok, false);
        assert.equal(timeoutRes.retryable, true);
      },
    );
  });

  it("preserves globalThis receiver for default/global fetch and detaches custom fetch", async () => {
    const originalFetch = globalThis.fetch;
    let strictCalls = 0;
    let dynamicCalls = 0;
    let customReceiver: unknown = Symbol("unset");

    await withHttpServer(
      (_req, res) => {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end("{}");
      },
      async (baseUrl) => {
        const strictFetch = function (
          this: unknown,
          input: Parameters<typeof globalThis.fetch>[0],
          init?: Parameters<typeof globalThis.fetch>[1],
        ) {
          if (this !== globalThis) {
            throw new TypeError("Failed to execute 'fetch' on 'Window': Illegal invocation");
          }
          strictCalls += 1;
          return originalFetch.call(globalThis, input, init);
        } as typeof globalThis.fetch;

        globalThis.fetch = strictFetch;
        try {
          // (a) Omitted config.fetch
          const defaultTransport = new HttpWebhookTransport({ endpoint: `${baseUrl}/hook` });
          const defaultRes = await defaultTransport.send(sampleReport("000000000011"), {
            idempotency_key: "id-a",
            attempt: 1,
          });
          assert.equal(defaultRes.ok, true, defaultRes.error_message);
          assert.equal(strictCalls, 1);

          // (b) Explicit config.fetch === globalThis.fetch
          const globalRefTransport = new HttpWebhookTransport({
            endpoint: `${baseUrl}/hook`,
            fetch: globalThis.fetch,
          });
          const globalRefRes = await globalRefTransport.send(sampleReport("000000000012"), {
            idempotency_key: "id-b",
            attempt: 1,
          });
          assert.equal(globalRefRes.ok, true, globalRefRes.error_message);
          assert.equal(strictCalls, 2);

          // (c) Dynamic stub installed after construction is picked up with globalThis receiver
          globalThis.fetch = function (
            this: unknown,
            input: Parameters<typeof globalThis.fetch>[0],
            init?: Parameters<typeof globalThis.fetch>[1],
          ) {
            if (this !== globalThis) {
              throw new TypeError("Failed to execute 'fetch' on 'Window': Illegal invocation");
            }
            dynamicCalls += 1;
            return originalFetch.call(globalThis, input, init);
          } as typeof globalThis.fetch;

          const dynamicRes = await defaultTransport.send(sampleReport("000000000013"), {
            idempotency_key: "id-c",
            attempt: 1,
          });
          assert.equal(dynamicRes.ok, true, dynamicRes.error_message);
          assert.equal(dynamicCalls, 1);

          // (d) Custom fetch is invoked detached (receiver is undefined, never transport instance)
          const customFetch = function (
            this: unknown,
            input: Parameters<typeof globalThis.fetch>[0],
            init?: Parameters<typeof globalThis.fetch>[1],
          ) {
            customReceiver = this;
            return originalFetch.call(globalThis, input, init);
          } as typeof globalThis.fetch;

          const customTransport = new HttpWebhookTransport({
            endpoint: `${baseUrl}/hook`,
            fetch: customFetch,
          });
          const customRes = await customTransport.send(sampleReport("000000000014"), {
            idempotency_key: "id-d",
            attempt: 1,
          });
          assert.equal(customRes.ok, true, customRes.error_message);
          assert.equal(customReceiver, undefined);
          assert.notEqual(customReceiver, customTransport);
        } finally {
          globalThis.fetch = originalFetch;
        }
      },
    );
  });
});

describe("OfflineStorageTransport", () => {
  it("queues when offline or retryable, drops non-retryable, and flushes with second scrubbing pass", async () => {
    let online = false;
    let clock = 10_000;
    const delivered: ReportV1[] = [];
    const storage = new MemoryStorageAdapter();

    let nextMode: "ok" | "503" | "400" = "ok";
    const inner: TransportAdapter = {
      name: "mock-inner",
      async send(report) {
        if (nextMode === "503") {
          return { ok: false, status_code: 503, retryable: true, error_message: "down" };
        }
        if (nextMode === "400") {
          return { ok: false, status_code: 400, retryable: false, error_message: "bad" };
        }
        delivered.push(report);
        return { ok: true, status_code: 200, retryable: false };
      },
    };

    const transport = new OfflineStorageTransport({
      inner,
      storage,
      is_online: () => online,
      queue_options: {
        base_backoff_ms: 500,
        max_attempts: 2,
        jitter_ratio: 0,
        now: () => clock,
        random: () => 0.5,
      },
    });

    // Offline enqueue
    const offlineRes = await transport.send(sampleReport("000000000001"), {
      idempotency_key: "01950f4c-2a6e-7c3d-9b1f-000000000001",
      attempt: 1,
    });
    assert.equal(offlineRes.ok, false);
    assert.equal(offlineRes.queued, true);
    assert.equal(await transport.getQueue().size(), 1);

    // Online + retryable 503 queues item
    online = true;
    nextMode = "503";
    const retryableRes = await transport.send(sampleReport("000000000002"), {
      idempotency_key: "01950f4c-2a6e-7c3d-9b1f-000000000002",
      attempt: 1,
    });
    assert.equal(retryableRes.queued, true);
    assert.equal(await transport.getQueue().size(), 2);

    // Online + non-retryable 400 does NOT queue
    nextMode = "400";
    const nonRetryRes = await transport.send(sampleReport("000000000003"), {
      idempotency_key: "01950f4c-2a6e-7c3d-9b1f-000000000003",
      attempt: 1,
    });
    assert.equal(nonRetryRes.ok, false);
    assert.equal(nonRetryRes.retryable, false);
    assert.equal(nonRetryRes.queued, undefined);
    assert.equal(await transport.getQueue().size(), 2);

    // Inject a late secret directly into storage to verify second scrubbing pass on flush().
    const stored = await storage.list();
    const first = stored.find((s) => s.report_id.endsWith("000000000001"))!;
    first.report.metadata = { injected: "alice@example.com" };
    await storage.put(first);

    nextMode = "ok";
    const flush1 = await transport.flush({ now_ms: clock });
    assert.equal(flush1.sent, 1);
    assert.equal(flush1.failed, 0);
    assert.equal(flush1.remaining, 1);
    assert.equal(JSON.stringify(delivered[0]).includes("alice@example.com"), false);
    assert.ok((delivered[0]?.privacy.redaction_count ?? 0) >= 1);

    // Advance past backoff for item 2
    clock += 500;
    const flush2 = await transport.flush({ now_ms: clock });
    assert.equal(flush2.sent, 1);
    assert.equal(flush2.remaining, 0);

    // Fail-closed if scrubber breaks during flush()
    const storageFail = new MemoryStorageAdapter();
    await storageFail.put({
      report_id: sampleReport("000000000009").report_id,
      report: sampleReport("000000000009"),
      attempts: 0,
      enqueued_at: 1,
      next_attempt_at: 1,
      byte_size: 100,
    });
    const brokenScrubber: ScrubberPlugin = {
      name: "broken-flush",
      version: "1.0.0",
      scrub() {
        throw new Error("scrub error");
      },
    };
    const failingTransport = new OfflineStorageTransport({
      inner,
      storage: storageFail,
      is_online: () => true,
      scrubbers: [brokenScrubber],
    });
    await assert.rejects(() => failingTransport.flush({ now_ms: 10 }), ScrubberFailureError);
  });
});

describe("ConsoleTransport", () => {
  it("respects naming_convention using injectable logger", async () => {
    const lines: string[] = [];
    const logger = {
      info(msg: unknown) {
        lines.push(String(msg));
      },
      log(msg: unknown) {
        lines.push(String(msg));
      },
    };

    const transport = new ConsoleTransport({
      logger,
      prefix: "[test]",
      serialization: { naming_convention: "camelCase", transform_custom_keys: false },
    });
    const res = await transport.send(sampleReport(), { idempotency_key: "id", attempt: 1 });
    assert.equal(res.ok, true);
    assert.equal(lines.length, 1);
    assert.ok(lines[0]?.startsWith("[test] "));
    const json = JSON.parse((lines[0] ?? "").slice("[test] ".length)) as Record<string, unknown>;
    assert.ok("reportId" in json);
    assert.ok("errorFingerprint" in json);
  });
});

describe("LocalStorageAdapter & IndexedDbStorageAdapter", () => {
  it("LocalStorageAdapter isolates queue key from salt key and handles corrupt JSON", async () => {
    const backing = createMemoryStorageLike();
    assert.throws(
      () => new LocalStorageAdapter({ storage: backing, key: LOCAL_STORAGE_SALT_KEY }),
      /collide/,
    );

    const adapter = new LocalStorageAdapter({ storage: backing });
    assert.notEqual(DEFAULT_LOCAL_STORAGE_QUEUE_KEY, LOCAL_STORAGE_SALT_KEY);

    backing.setItem(DEFAULT_LOCAL_STORAGE_QUEUE_KEY, "{not-valid-json");
    assert.deepEqual(await adapter.list(), []);

    const report = sampleReport();
    await adapter.put({
      report_id: report.report_id,
      report,
      attempts: 0,
      enqueued_at: 20,
      next_attempt_at: 20,
      byte_size: 120,
    });
    const report2 = sampleReport("000000000002");
    await adapter.put({
      report_id: report2.report_id,
      report: report2,
      attempts: 0,
      enqueued_at: 10,
      next_attempt_at: 10,
      byte_size: 120,
    });

    const list = await adapter.list();
    assert.equal(list.length, 2);
    assert.equal(list[0]?.report_id, report2.report_id);

    await adapter.remove(report2.report_id);
    assert.equal((await adapter.list()).length, 1);

    await adapter.clear();
    assert.equal(backing.raw.has(DEFAULT_LOCAL_STORAGE_QUEUE_KEY), false);
  });

  it("IndexedDbStorageAdapter supports CRUD and chronological ordering on mock IDBFactory", async () => {
    const adapter = new IndexedDbStorageAdapter({
      indexedDB: createMockIdbFactory(),
      dbName: "test-db",
      storeName: DEFAULT_INDEXEDDB_STORE,
    });

    const r1 = sampleReport("000000000001");
    const r2 = sampleReport("000000000002");
    await adapter.put({
      report_id: r1.report_id,
      report: r1,
      attempts: 0,
      enqueued_at: 200,
      next_attempt_at: 200,
      byte_size: 100,
    });
    await adapter.put({
      report_id: r2.report_id,
      report: r2,
      attempts: 1,
      enqueued_at: 100,
      next_attempt_at: 500,
      byte_size: 100,
    });

    const items = await adapter.list();
    assert.equal(items.length, 2);
    assert.equal(items[0]?.report_id, r2.report_id);
    assert.equal(items[1]?.report_id, r1.report_id);

    await adapter.remove(r2.report_id);
    assert.equal((await adapter.list()).length, 1);

    await adapter.clear();
    assert.equal((await adapter.list()).length, 0);
    await adapter.close();
  });
});
