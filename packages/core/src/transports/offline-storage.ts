import {
  OfflineQueue,
  buildScrubberPipeline,
  mergePrivacyRedactions,
} from "../offline-queue.js";
import { runScrubbersFailClosed } from "../privacy/invariants.js";
import { MemoryStorageAdapter } from "../storage/memory-storage.js";
import type {
  FlushResult,
  FlushableTransportAdapter,
  OfflineStorageTransportConfig,
  ReportV1,
  ScrubberPlugin,
  SerializationOptions,
  TransportAdapter,
  TransportContext,
  TransportResult,
} from "../types.js";

function defaultIsOnline(): boolean {
  if (typeof globalThis.navigator !== "undefined" && typeof globalThis.navigator.onLine === "boolean") {
    return globalThis.navigator.onLine;
  }
  return true;
}

export class OfflineStorageTransport implements FlushableTransportAdapter {
  public readonly name = "offline-storage";
  private readonly inner: TransportAdapter;
  private readonly queue: OfflineQueue;
  private readonly scrubbers: readonly ScrubberPlugin[];
  private readonly isOnline: () => boolean;
  private readonly serialization: SerializationOptions | undefined;

  constructor(config: OfflineStorageTransportConfig) {
    this.inner = config.inner;
    this.scrubbers = buildScrubberPipeline(config.scrubbers);
    this.isOnline = config.is_online ?? defaultIsOnline;
    this.serialization = config.serialization;

    if (config.queue) {
      this.queue = config.queue;
    } else {
      this.queue = new OfflineQueue({
        storage: config.storage ?? new MemoryStorageAdapter(),
        scrubbers: this.scrubbers,
        ...config.queue_options,
      });
    }
  }

  getQueue(): OfflineQueue {
    return this.queue;
  }

  async send(report: ReportV1, ctx: TransportContext): Promise<TransportResult> {
    if (!this.isOnline()) {
      const enqueued = await this.queue.enqueue(report, {
        attempts: 0,
        last_error_code: "OFFLINE",
      });
      if (!enqueued.accepted) {
        return {
          ok: false,
          retryable: false,
          queued: false,
          error_message: "Report rejected by offline queue: oversize",
        };
      }
      return {
        ok: false,
        retryable: true,
        queued: true,
        error_message: "Offline: report queued",
      };
    }

    const forwardCtx: TransportContext = {
      ...ctx,
      ...(ctx.serialization !== undefined
        ? { serialization: ctx.serialization }
        : this.serialization !== undefined
          ? { serialization: this.serialization }
          : {}),
    };

    const result = await this.inner.send(report, forwardCtx);
    if (result.ok || !result.retryable) {
      return result;
    }

    const errorCode =
      result.status_code !== undefined ? `HTTP_${result.status_code}` : "NETWORK_ERROR";
    const enqueued = await this.queue.enqueue(report, {
      attempts: Math.max(1, ctx.attempt),
      last_error_code: errorCode,
    });

    return {
      ...result,
      ok: false,
      retryable: true,
      queued: enqueued.accepted,
    };
  }

  async flush(options: { now_ms?: number; signal?: AbortSignal } = {}): Promise<FlushResult> {
    if (!this.isOnline()) {
      return {
        sent: 0,
        failed: 0,
        remaining: await this.queue.size(),
      };
    }

    const dueItems = await this.queue.listDue(options.now_ms);
    let sent = 0;
    let failed = 0;

    for (const item of dueItems) {
      // Second fail-closed scrubbing barrier before transport on rehydrated items.
      const scrubResult = runScrubbersFailClosed(item.report, this.scrubbers);
      const scrubbedReport: ReportV1 = {
        ...scrubResult.value,
        privacy: mergePrivacyRedactions(
          scrubResult.value.privacy,
          scrubResult.redaction_count,
          scrubResult.redacted_rules,
        ),
      };

      const ctx: TransportContext = {
        idempotency_key: item.report_id,
        attempt: item.attempts + 1,
        ...(this.serialization !== undefined ? { serialization: this.serialization } : {}),
        ...(options.signal !== undefined ? { signal: options.signal } : {}),
      };

      const result = await this.inner.send(scrubbedReport, ctx);
      if (result.ok) {
        await this.queue.remove(item.report_id);
        sent += 1;
      } else if (!result.retryable) {
        await this.queue.remove(item.report_id);
        failed += 1;
      } else {
        const errorCode =
          result.status_code !== undefined ? `HTTP_${result.status_code}` : "NETWORK_ERROR";
        const retryResult = await this.queue.markRetry(item, errorCode);
        if (retryResult.dropped) {
          failed += 1;
        }
      }
    }

    return {
      sent,
      failed,
      remaining: await this.queue.size(),
    };
  }
}
