import { utf8Encode } from "./crypto/hmac.js";
import { DefaultScrubberPlugin } from "./privacy/default-scrubber.js";
import { REDACTED_RULE_RE, runScrubbersFailClosed } from "./privacy/invariants.js";
import type {
  OfflineQueueConfig,
  OfflineQueueEnqueueOptions,
  OfflineQueueEnqueueResult,
  OfflineQueueRetryResult,
  PrivacyBlock,
  ReportV1,
  ScrubberPlugin,
  StorageAdapter,
  StoredQueueItem,
} from "./types.js";

export const DEFAULT_OFFLINE_QUEUE_MAX_ITEMS = 100;
export const DEFAULT_OFFLINE_QUEUE_MAX_TOTAL_BYTES = 2 * 1024 * 1024;
export const DEFAULT_OFFLINE_QUEUE_MAX_REPORT_BYTES = 64 * 1024;
export const DEFAULT_OFFLINE_QUEUE_BASE_BACKOFF_MS = 1_000;
export const DEFAULT_OFFLINE_QUEUE_MAX_BACKOFF_MS = 300_000;
export const DEFAULT_OFFLINE_QUEUE_MAX_ATTEMPTS = 8;
export const DEFAULT_OFFLINE_QUEUE_JITTER_RATIO = 0.2;

const MAX_REDACTION_COUNT = 100_000;
const MAX_REDACTED_RULES = 32;

export function buildScrubberPipeline(
  customScrubbers?: readonly ScrubberPlugin[],
): readonly ScrubberPlugin[] {
  if (!customScrubbers || customScrubbers.length === 0) {
    return [new DefaultScrubberPlugin()];
  }
  const first = customScrubbers[0];
  if (first instanceof DefaultScrubberPlugin) {
    return [...customScrubbers];
  }
  return [new DefaultScrubberPlugin(), ...customScrubbers];
}

export function mergePrivacyRedactions(
  privacy: PrivacyBlock,
  addedCount: number,
  addedRules: readonly string[],
): PrivacyBlock {
  const mergedCount = Math.min(MAX_REDACTION_COUNT, Math.max(0, privacy.redaction_count + addedCount));
  const rules = new Set<string>();

  if (privacy.redacted_rules) {
    for (const rule of privacy.redacted_rules) {
      if (REDACTED_RULE_RE.test(rule) && rules.size < MAX_REDACTED_RULES) {
        rules.add(rule);
      }
    }
  }
  for (const rule of addedRules) {
    if (REDACTED_RULE_RE.test(rule) && rules.size < MAX_REDACTED_RULES) {
      rules.add(rule);
    }
  }

  return {
    ...privacy,
    redaction_count: mergedCount,
    ...(rules.size > 0 ? { redacted_rules: Array.from(rules) } : {}),
  };
}

function assertPositiveInt(value: number, label: string): void {
  if (!Number.isInteger(value) || value < 1) {
    throw new RangeError(`${label} must be a positive integer`);
  }
}

export class OfflineQueue {
  private readonly storage: StorageAdapter;
  private readonly maxItems: number;
  private readonly maxTotalBytes: number;
  private readonly maxReportBytes: number;
  private readonly baseBackoffMs: number;
  private readonly maxBackoffMs: number;
  private readonly maxAttempts: number;
  private readonly jitterRatio: number;
  private readonly scrubbers: readonly ScrubberPlugin[];
  private readonly now: () => number;
  private readonly random: () => number;

  constructor(config: OfflineQueueConfig) {
    this.storage = config.storage;
    this.maxItems = config.max_items ?? DEFAULT_OFFLINE_QUEUE_MAX_ITEMS;
    this.maxTotalBytes = config.max_total_bytes ?? DEFAULT_OFFLINE_QUEUE_MAX_TOTAL_BYTES;
    this.maxReportBytes = config.max_report_bytes ?? DEFAULT_OFFLINE_QUEUE_MAX_REPORT_BYTES;
    this.baseBackoffMs = config.base_backoff_ms ?? DEFAULT_OFFLINE_QUEUE_BASE_BACKOFF_MS;
    this.maxBackoffMs = config.max_backoff_ms ?? DEFAULT_OFFLINE_QUEUE_MAX_BACKOFF_MS;
    this.maxAttempts = config.max_attempts ?? DEFAULT_OFFLINE_QUEUE_MAX_ATTEMPTS;
    this.jitterRatio = config.jitter_ratio ?? DEFAULT_OFFLINE_QUEUE_JITTER_RATIO;

    assertPositiveInt(this.maxItems, "max_items");
    assertPositiveInt(this.maxTotalBytes, "max_total_bytes");
    assertPositiveInt(this.maxReportBytes, "max_report_bytes");
    assertPositiveInt(this.maxAttempts, "max_attempts");

    if (!Number.isFinite(this.baseBackoffMs) || this.baseBackoffMs < 0) {
      throw new RangeError("base_backoff_ms must be a non-negative finite number");
    }
    if (!Number.isFinite(this.maxBackoffMs) || this.maxBackoffMs < this.baseBackoffMs) {
      throw new RangeError("max_backoff_ms must be >= base_backoff_ms");
    }
    if (!Number.isFinite(this.jitterRatio) || this.jitterRatio < 0 || this.jitterRatio > 1) {
      throw new RangeError("jitter_ratio must be between 0 and 1");
    }

    this.scrubbers = buildScrubberPipeline(config.scrubbers);
    this.now = config.now ?? (() => Date.now());
    this.random = config.random ?? (() => Math.random());
  }

  getMaxAttempts(): number {
    return this.maxAttempts;
  }

  computeBackoffDelayMs(attempt: number): number {
    const n = Math.max(1, Math.floor(attempt));
    const exp = Math.min(this.maxBackoffMs, this.baseBackoffMs * 2 ** (n - 1));
    const jitter = (this.random() * 2 - 1) * exp * this.jitterRatio;
    return Math.min(this.maxBackoffMs, Math.max(0, Math.round(exp + jitter)));
  }

  async enqueue(
    report: ReportV1,
    options: OfflineQueueEnqueueOptions = {},
  ): Promise<OfflineQueueEnqueueResult> {
    // Pre-storage fail-closed scrubbing barrier.
    const scrubResult = runScrubbersFailClosed(report, this.scrubbers);
    const scrubbedReport: ReportV1 = {
      ...scrubResult.value,
      privacy: mergePrivacyRedactions(
        scrubResult.value.privacy,
        scrubResult.redaction_count,
        scrubResult.redacted_rules,
      ),
    };

    const byteSize = utf8Encode(JSON.stringify(scrubbedReport)).byteLength;
    if (byteSize > this.maxReportBytes || byteSize > this.maxTotalBytes) {
      return {
        accepted: false,
        evicted_count: 0,
        reason: "oversize",
      };
    }

    const items = (await this.storage.list()).sort((a, b) => a.enqueued_at - b.enqueued_at);
    const existing = items.find((entry) => entry.report_id === scrubbedReport.report_id);
    if (existing) {
      return {
        accepted: true,
        duplicate: true,
        evicted_count: 0,
        reason: "duplicate",
        item: existing,
      };
    }

    let totalBytes = items.reduce((sum, entry) => sum + entry.byte_size, 0);
    let evictedCount = 0;

    while (
      items.length > 0 &&
      (items.length >= this.maxItems || totalBytes + byteSize > this.maxTotalBytes)
    ) {
      const oldest = items.shift();
      if (!oldest) {
        break;
      }
      await this.storage.remove(oldest.report_id);
      totalBytes -= oldest.byte_size;
      evictedCount += 1;
    }

    const attempts = options.attempts ?? 0;
    const nowMs = this.now();
    const nextAttemptAt =
      options.next_attempt_at ??
      (attempts > 0 ? nowMs + this.computeBackoffDelayMs(attempts) : nowMs);

    const item: StoredQueueItem = {
      report_id: scrubbedReport.report_id,
      report: scrubbedReport,
      attempts,
      enqueued_at: nowMs,
      next_attempt_at: nextAttemptAt,
      byte_size: byteSize,
      ...(options.last_error_code !== undefined
        ? { last_error_code: options.last_error_code }
        : {}),
    };

    await this.storage.put(item);

    return {
      accepted: true,
      duplicate: false,
      evicted_count: evictedCount,
      item,
    };
  }

  async list(): Promise<StoredQueueItem[]> {
    return (await this.storage.list()).sort((a, b) => a.enqueued_at - b.enqueued_at);
  }

  async listDue(nowMs?: number): Promise<StoredQueueItem[]> {
    const cutoff = nowMs ?? this.now();
    const items = await this.list();
    return items.filter((item) => item.next_attempt_at <= cutoff);
  }

  async markRetry(item: StoredQueueItem, errorCode?: string): Promise<OfflineQueueRetryResult> {
    const nextAttempts = item.attempts + 1;
    if (nextAttempts >= this.maxAttempts) {
      await this.storage.remove(item.report_id);
      return { dropped: true };
    }

    const nextErrorCode = errorCode ?? item.last_error_code;
    const updated: StoredQueueItem = {
      ...item,
      attempts: nextAttempts,
      next_attempt_at: this.now() + this.computeBackoffDelayMs(nextAttempts),
      ...(nextErrorCode !== undefined ? { last_error_code: nextErrorCode } : {}),
    };

    await this.storage.put(updated);
    return { dropped: false, item: updated };
  }

  async remove(report_id: string): Promise<void> {
    await this.storage.remove(report_id);
  }

  async clear(): Promise<void> {
    await this.storage.clear();
  }

  async size(): Promise<number> {
    const items = await this.storage.list();
    return items.length;
  }
}
