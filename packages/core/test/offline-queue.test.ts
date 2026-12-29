import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  DEFAULT_OFFLINE_QUEUE_BASE_BACKOFF_MS,
  DEFAULT_OFFLINE_QUEUE_JITTER_RATIO,
  DEFAULT_OFFLINE_QUEUE_MAX_ATTEMPTS,
  DEFAULT_OFFLINE_QUEUE_MAX_ITEMS,
  DEFAULT_OFFLINE_QUEUE_MAX_REPORT_BYTES,
  DEFAULT_OFFLINE_QUEUE_MAX_TOTAL_BYTES,
  OfflineQueue,
} from "../src/offline-queue.js";
import { ScrubberFailureError } from "../src/privacy/invariants.js";
import { MemoryStorageAdapter } from "../src/storage/memory-storage.js";
import type { ReportV1, ScrubberPlugin } from "../src/types.js";

function makeReport(index: number, extraMetadata?: Record<string, string>): ReportV1 {
  const suffix = String(index).padStart(12, "0");
  return {
    schema_version: "1.0",
    report_id: `01950f4c-2a6e-7c3d-9b1f-${suffix}`,
    created_at: "2026-12-28T21:00:00.000Z",
    category: "ui.test_event",
    app: { name: "queue-test", version: "1.0.0", platform: "node" },
    breadcrumbs: [],
    environment: { runtime: "node" },
    ...(extraMetadata !== undefined ? { metadata: extraMetadata } : {}),
    privacy: {
      mode: "key-only",
      scrubber_version: "1.0.0",
      redaction_count: 0,
    },
  };
}

describe("OfflineQueue", () => {
  it("exports expected v1 default limits", () => {
    assert.equal(DEFAULT_OFFLINE_QUEUE_MAX_ITEMS, 100);
    assert.equal(DEFAULT_OFFLINE_QUEUE_MAX_TOTAL_BYTES, 2 * 1024 * 1024);
    assert.equal(DEFAULT_OFFLINE_QUEUE_MAX_REPORT_BYTES, 64 * 1024);
    assert.equal(DEFAULT_OFFLINE_QUEUE_BASE_BACKOFF_MS, 1_000);
    assert.equal(DEFAULT_OFFLINE_QUEUE_MAX_ATTEMPTS, 8);
    assert.equal(DEFAULT_OFFLINE_QUEUE_JITTER_RATIO, 0.2);
  });

  it("evicts oldest items when max_items is exceeded", async () => {
    let clock = 1_000;
    const queue = new OfflineQueue({
      storage: new MemoryStorageAdapter(),
      max_items: 3,
      now: () => {
        clock += 10;
        return clock;
      },
    });

    await queue.enqueue(makeReport(1));
    await queue.enqueue(makeReport(2));
    await queue.enqueue(makeReport(3));
    const fourth = await queue.enqueue(makeReport(4));

    assert.equal(fourth.accepted, true);
    assert.equal(fourth.evicted_count, 1);

    const remaining = await queue.list();
    assert.equal(remaining.length, 3);
    assert.deepEqual(
      remaining.map((i) => i.report_id),
      [makeReport(2).report_id, makeReport(3).report_id, makeReport(4).report_id],
    );
  });

  it("evicts oldest items when max_total_bytes is exceeded", async () => {
    let clock = 2_000;
    const baseReport = makeReport(1, { note: "a".repeat(200) });
    const singleSize = new TextEncoder().encode(JSON.stringify(baseReport)).byteLength;

    const queue = new OfflineQueue({
      storage: new MemoryStorageAdapter(),
      max_items: 10,
      max_report_bytes: singleSize + 200,
      max_total_bytes: singleSize * 2 + 50,
      now: () => {
        clock += 10;
        return clock;
      },
    });

    await queue.enqueue(makeReport(1, { note: "a".repeat(200) }));
    await queue.enqueue(makeReport(2, { note: "b".repeat(200) }));
    const third = await queue.enqueue(makeReport(3, { note: "c".repeat(200) }));

    assert.equal(third.accepted, true);
    assert.ok(third.evicted_count >= 1);

    const items = await queue.list();
    assert.equal(items.length, 2);
    assert.equal(items[0]?.report_id, makeReport(2).report_id);
    assert.equal(items[1]?.report_id, makeReport(3).report_id);
  });

  it("rejects oversize single reports without modifying existing queue items", async () => {
    const storage = new MemoryStorageAdapter();
    const queue = new OfflineQueue({
      storage,
      max_report_bytes: 500,
    });

    const small = await queue.enqueue(makeReport(1));
    assert.equal(small.accepted, true);

    const large = await queue.enqueue(makeReport(2, { blob: "x".repeat(800) }));
    assert.equal(large.accepted, false);
    assert.equal(large.reason, "oversize");
    assert.equal(large.evicted_count, 0);

    const items = await queue.list();
    assert.equal(items.length, 1);
    assert.equal(items[0]?.report_id, makeReport(1).report_id);
  });

  it("deduplicates idempotently by report_id", async () => {
    const queue = new OfflineQueue({
      storage: new MemoryStorageAdapter(),
      now: () => 5_000,
    });

    const report = makeReport(42);
    const first = await queue.enqueue(report);
    const second = await queue.enqueue(report);

    assert.equal(first.accepted, true);
    assert.equal(first.duplicate, false);
    assert.equal(second.accepted, true);
    assert.equal(second.duplicate, true);
    assert.equal(second.reason, "duplicate");
    assert.equal(await queue.size(), 1);
  });

  it("computes exponential backoff with deterministic jitter and drops after max_attempts", async () => {
    let currentTime = 10_000;
    const storage = new MemoryStorageAdapter();
    const queue = new OfflineQueue({
      storage,
      base_backoff_ms: 1_000,
      max_backoff_ms: 5_000,
      max_attempts: 3,
      jitter_ratio: 0.2,
      now: () => currentTime,
      random: () => 1, // max positive jitter (+20%)
    });

    assert.equal(queue.computeBackoffDelayMs(1), 1_200);
    assert.equal(queue.computeBackoffDelayMs(2), 2_400);
    assert.equal(queue.computeBackoffDelayMs(3), 4_800);
    assert.equal(queue.computeBackoffDelayMs(4), 5_000); // capped at max_backoff_ms

    const enqueued = await queue.enqueue(makeReport(7));
    assert.ok(enqueued.item);

    const dueInitial = await queue.listDue(currentTime);
    assert.equal(dueInitial.length, 1);

    const retry1 = await queue.markRetry(enqueued.item, "HTTP_503");
    assert.equal(retry1.dropped, false);
    assert.equal(retry1.item?.attempts, 1);
    assert.equal(retry1.item?.next_attempt_at, currentTime + 1_200);
    assert.equal(retry1.item?.last_error_code, "HTTP_503");
    assert.equal((await queue.listDue(currentTime + 1_199)).length, 0);
    assert.equal((await queue.listDue(currentTime + 1_200)).length, 1);

    currentTime += 1_200;
    const retry2 = await queue.markRetry(retry1.item!, "HTTP_503");
    assert.equal(retry2.dropped, false);
    assert.equal(retry2.item?.attempts, 2);
    assert.equal(retry2.item?.next_attempt_at, currentTime + 2_400);

    currentTime += 2_400;
    const retry3 = await queue.markRetry(retry2.item!, "HTTP_503");
    assert.equal(retry3.dropped, true);
    assert.equal(await queue.size(), 0);
  });

  it("scrubs pre-storage and fails closed without persisting when a scrubber throws", async () => {
    const storage = new MemoryStorageAdapter();
    const queue = new OfflineQueue({ storage });

    const dirty = makeReport(9, {
      message: "Contact alice@example.com with password=supersecret",
      amount: "100.00",
    });

    const result = await queue.enqueue(dirty);
    assert.equal(result.accepted, true);

    const stored = await storage.list();
    assert.equal(stored.length, 1);
    const serialized = JSON.stringify(stored[0]?.report);
    assert.equal(serialized.includes("alice@example.com"), false);
    assert.equal(serialized.includes("supersecret"), false);
    assert.equal(serialized.includes("100.00"), false);
    assert.ok((stored[0]?.report.privacy.redaction_count ?? 0) >= 3);

    const brokenScrubber: ScrubberPlugin = {
      name: "broken-queue-scrubber",
      version: "1.0.0",
      scrub() {
        throw new Error("boom");
      },
    };
    const failStorage = new MemoryStorageAdapter();
    const failingQueueIsolated = new OfflineQueue({
      storage: failStorage,
      scrubbers: [brokenScrubber],
    });

    await assert.rejects(
      () => failingQueueIsolated.enqueue(makeReport(10)),
      (err: unknown) =>
        err instanceof ScrubberFailureError && err.scrubber_name === "broken-queue-scrubber",
    );
    assert.equal((await failStorage.list()).length, 0);
  });
});
