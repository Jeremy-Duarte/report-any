import {
  computeErrorFingerprint,
  normalizeStackFrame,
  sanitizeStackFile,
} from "./fingerprint.js";
export { sanitizeStackFile };
import { mergePrivacyRedactions } from "./offline-queue.js";
import { DefaultScrubberPlugin } from "./privacy/default-scrubber.js";
import {
  ACTION_RE,
  ERROR_CODE_RE,
  SEMANTIC_KEY_RE,
  ScrubberFailureError,
  runScrubbersFailClosed,
} from "./privacy/invariants.js";
import { resolveTargetKey } from "./privacy/key-resolver.js";
import { Pseudonymizer } from "./privacy/pseudonymizer.js";
import { sanitizeRoute } from "./privacy/route-sanitizer.js";
import { DEFAULT_RING_BUFFER_CAPACITY, RingBuffer } from "./ring-buffer.js";
import { StateFlagsRegistry } from "./state-flags.js";
import { attachTicketRef, normalizeTicketRef } from "./ticket-ref.js";
import { assertValidReport } from "./validator.js";
import type {
  Breadcrumb,
  BreadcrumbInput,
  BuildReportInput,
  BusinessMetadata,
  CapturedErrorResult,
  FlatSafeMap,
  FlushOptions,
  FlushResult,
  FlushableTransportAdapter,
  KeyPolicy,
  KeyResolverElement,
  ParameterizedRoute,
  PrivacyMode,
  PseudonymizedSubject,
  PseudonymousIdsInput,
  RecorderContext,
  RecorderPlugin,
  ReportEnvironment,
  ReportSubmissionResult,
  ReportV1,
  ReporterConfig,
  ReporterEventHandler,
  ReporterEventName,
  ReporterEventPayloads,
  SanitizedError,
  ScrubResult,
  ScrubberPlugin,
  SemanticKey,
  SerializationOptions,
  StackFrame,
  StateFlags,
  TransportAdapter,
  TransportContext,
} from "./types.js";

const V8_FRAME_WITH_FN_RE = /^\s*at\s+(.+?)\s+\((.+?):(\d+):(\d+)\)\s*$/;
const V8_FRAME_ANON_RE = /^\s*at\s+(.+?):(\d+):(\d+)\s*$/;
const FIREFOX_FRAME_RE = /^\s*(.*?)@(.+?):(\d+):(\d+)\s*$/;

interface StoredBreadcrumbEntry {
  breadcrumb: Breadcrumb;
  redaction_count: number;
  redacted_rules: readonly string[];
}

function defaultGenerateId(): string {
  if (typeof globalThis.crypto?.randomUUID === "function") {
    return globalThis.crypto.randomUUID();
  }
  const bytes = new Uint8Array(16);
  globalThis.crypto.getRandomValues(bytes);
  bytes[6] = ((bytes[6] ?? 0) & 0x0f) | 0x40;
  bytes[8] = ((bytes[8] ?? 0) & 0x3f) | 0x80;
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

function toIsoUtc(timestampMs: number): string {
  return new Date(timestampMs).toISOString();
}

export function parseStackFrames(stack: string): StackFrame[] {
  const frames: StackFrame[] = [];
  const lines = stack.split(/\r?\n/);

  for (const line of lines) {
    if (frames.length >= 30) {
      break;
    }

    let match = V8_FRAME_WITH_FN_RE.exec(line);
    if (match) {
      const rawFn = (match[1] ?? "").trim();
      const rawFile = match[2] ?? "";
      const lineNo = Number.parseInt(match[3] ?? "0", 10);
      const colNo = Number.parseInt(match[4] ?? "0", 10);
      if (rawFile.trim().length > 0) {
        const normalized = normalizeStackFrame({
          ...(rawFn.length > 0 ? { fn: rawFn } : {}),
          file: rawFile,
          line: Number.isInteger(lineNo) && lineNo >= 0 ? lineNo : 0,
          column: Number.isInteger(colNo) && colNo >= 0 ? colNo : 0,
        });
        if (normalized.file.length > 0) {
          frames.push(normalized);
        }
      }
      continue;
    }

    match = V8_FRAME_ANON_RE.exec(line);
    if (match) {
      const rawFile = match[1] ?? "";
      const lineNo = Number.parseInt(match[2] ?? "0", 10);
      const colNo = Number.parseInt(match[3] ?? "0", 10);
      if (rawFile.trim().length > 0) {
        const normalized = normalizeStackFrame({
          file: rawFile,
          line: Number.isInteger(lineNo) && lineNo >= 0 ? lineNo : 0,
          column: Number.isInteger(colNo) && colNo >= 0 ? colNo : 0,
        });
        if (normalized.file.length > 0) {
          frames.push(normalized);
        }
      }
      continue;
    }

    match = FIREFOX_FRAME_RE.exec(line);
    if (match) {
      const rawFn = (match[1] ?? "").trim();
      const rawFile = match[2] ?? "";
      const lineNo = Number.parseInt(match[3] ?? "0", 10);
      const colNo = Number.parseInt(match[4] ?? "0", 10);
      if (rawFile.trim().length > 0) {
        const normalized = normalizeStackFrame({
          ...(rawFn.length > 0 ? { fn: rawFn } : {}),
          file: rawFile,
          line: Number.isInteger(lineNo) && lineNo >= 0 ? lineNo : 0,
          column: Number.isInteger(colNo) && colNo >= 0 ? colNo : 0,
        });
        if (normalized.file.length > 0) {
          frames.push(normalized);
        }
      }
    }
  }

  return frames;
}

function sanitizePrebuiltFrames(rawFrames: unknown): StackFrame[] | undefined {
  if (!Array.isArray(rawFrames)) {
    return undefined;
  }
  const frames: StackFrame[] = [];
  for (const entry of rawFrames) {
    if (frames.length >= 30) {
      break;
    }
    if (entry === null || typeof entry !== "object" || Array.isArray(entry)) {
      continue;
    }
    const obj = entry as Record<string, unknown>;
    if (typeof obj.file !== "string" || obj.file.length === 0) {
      continue;
    }
    frames.push(
      normalizeStackFrame({
        ...(typeof obj.fn === "string" && obj.fn.length > 0 ? { fn: obj.fn } : {}),
        file: obj.file,
        ...(typeof obj.line === "number" ? { line: obj.line } : {}),
        ...(typeof obj.column === "number" ? { column: obj.column } : {}),
        ...(typeof obj.in_app === "boolean" ? { in_app: obj.in_app } : {}),
      }),
    );
  }
  return frames.length > 0 ? frames : undefined;
}

export function normalizeError(error: unknown): SanitizedError {
  if (error instanceof Error) {
    const rawCode = (error as { code?: unknown }).code;
    const code =
      typeof rawCode === "string" && ERROR_CODE_RE.test(rawCode) ? rawCode : undefined;
    const frames = typeof error.stack === "string" ? parseStackFrames(error.stack) : [];
    const name = (error.name || "Error").slice(0, 128);
    const message = (error.message || "").slice(0, 512);

    return {
      name,
      message,
      ...(code !== undefined ? { code } : {}),
      ...(frames.length > 0 ? { stack_frames: frames } : {}),
    };
  }

  if (typeof error === "string") {
    return {
      name: "Error",
      message: error.slice(0, 512),
    };
  }

  if (error !== null && typeof error === "object" && !Array.isArray(error)) {
    const obj = error as Record<string, unknown>;
    const hasErrorShape =
      typeof obj.name === "string" ||
      typeof obj.message === "string" ||
      typeof obj.stack === "string" ||
      Array.isArray(obj.stack_frames);

    if (hasErrorShape) {
      const name =
        typeof obj.name === "string" && obj.name.length > 0 ? obj.name.slice(0, 128) : "Error";
      const message = typeof obj.message === "string" ? obj.message.slice(0, 512) : "";
      const code =
        typeof obj.code === "string" && ERROR_CODE_RE.test(obj.code) ? obj.code : undefined;
      const frames =
        Array.isArray(obj.stack_frames)
          ? sanitizePrebuiltFrames(obj.stack_frames)
          : typeof obj.stack === "string"
            ? parseStackFrames(obj.stack)
            : undefined;

      return {
        name,
        message,
        ...(code !== undefined ? { code } : {}),
        ...(frames !== undefined && frames.length > 0 ? { stack_frames: frames } : {}),
      };
    }

    return {
      name: "UnknownError",
      message: "Non-Error value thrown",
    };
  }

  return {
    name: "UnknownError",
    message: String(error).slice(0, 512),
  };
}

function clampFlatSafeMap(map: FlatSafeMap): FlatSafeMap {
  const out: FlatSafeMap = {};
  for (const [k, v] of Object.entries(map)) {
    out[k] = typeof v === "string" ? v.slice(0, 256) : v;
  }
  return out;
}

function clampBusinessMetadata(metadata: BusinessMetadata): BusinessMetadata {
  const out: BusinessMetadata = {};
  for (const [k, v] of Object.entries(metadata)) {
    if (typeof v === "string") {
      out[k] = v.slice(0, 256);
    } else if (v !== null && typeof v === "object" && !Array.isArray(v)) {
      out[k] = clampFlatSafeMap(v);
    } else {
      out[k] = v;
    }
  }
  return out;
}

export function clampReportLengths(report: ReportV1): ReportV1 {
  const out: ReportV1 = {
    ...report,
    breadcrumbs: report.breadcrumbs.map((crumb) => {
      if (!crumb.meta) {
        return crumb;
      }
      const clampedMeta = clampFlatSafeMap(crumb.meta);
      return { ...crumb, meta: clampedMeta };
    }),
  };

  if (out.user_note !== undefined) {
    out.user_note = out.user_note.slice(0, 500);
  }

  if (out.error !== undefined) {
    const clampedError: SanitizedError = {
      ...out.error,
      name: out.error.name.slice(0, 128),
      message: out.error.message.slice(0, 512),
      ...(out.error.stack_frames !== undefined
        ? {
            stack_frames: out.error.stack_frames.slice(0, 30).map((frame) => ({
              ...frame,
              file: frame.file.slice(0, 256),
              ...(frame.fn !== undefined ? { fn: frame.fn.slice(0, 128) } : {}),
            })),
          }
        : {}),
    };
    out.error = clampedError;
  }

  if (out.metadata !== undefined) {
    out.metadata = clampBusinessMetadata(out.metadata);
  }

  if (out.ticket_ref?.meta !== undefined) {
    out.ticket_ref = {
      ...out.ticket_ref,
      meta: clampFlatSafeMap(out.ticket_ref.meta),
    };
  }

  return out;
}

function detectRuntime(): ReportEnvironment["runtime"] {
  if (typeof globalThis.window !== "undefined" && typeof globalThis.document !== "undefined") {
    return "browser";
  }
  return "node";
}

function isFlushableTransport(transport: TransportAdapter): transport is FlushableTransportAdapter {
  return typeof (transport as Partial<FlushableTransportAdapter>).flush === "function";
}

function sameErrorShape(a: SanitizedError | undefined, b: SanitizedError | undefined): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

export class Reporter {
  private readonly app: ReporterConfig["app"];
  private readonly baseEnvironment: ReportEnvironment;
  private readonly buffer: RingBuffer<StoredBreadcrumbEntry>;
  private readonly serialization: SerializationOptions;
  private readonly privacyMode: PrivacyMode;
  private readonly keyPolicy: KeyPolicy;
  private readonly routePatterns: readonly string[] | undefined;
  private readonly keyResolverConfig: NonNullable<ReporterConfig["privacy"]>;
  private readonly pseudonymizer: Pseudonymizer | null;
  private readonly defaultScrubber: DefaultScrubberPlugin;
  private readonly scrubbers: readonly ScrubberPlugin[];
  private readonly stateFlags: StateFlagsRegistry;
  private readonly explicitStateFlags = new Set<string>();
  private readonly autoDetectStateFlags: boolean;
  private readonly recorders: readonly RecorderPlugin[];
  private readonly transport: TransportAdapter;
  private readonly now: () => number;
  private readonly generateId: () => string;
  private readonly listeners = new Map<ReporterEventName, Set<(payload: unknown) => void>>();

  private started = false;
  private seq = 0;
  private currentRoute: ParameterizedRoute | undefined;
  private subject: PseudonymizedSubject | undefined;
  private readonly rawSubjectIds = new Set<string>();
  private pendingInitialIds: PseudonymousIdsInput | undefined;
  private lastCapturedError:
    | {
        error: SanitizedError;
        target_key?: SemanticKey;
        route?: ParameterizedRoute;
        redaction_count: number;
        redacted_rules: readonly string[];
      }
    | undefined;

  constructor(config: ReporterConfig) {
    this.app = { ...config.app };
    this.baseEnvironment = {
      runtime: config.environment?.runtime ?? detectRuntime(),
      ...(config.environment?.os_family !== undefined
        ? { os_family: config.environment.os_family }
        : {}),
      ...(config.environment?.browser_family !== undefined
        ? { browser_family: config.environment.browser_family }
        : {}),
      ...(config.environment?.locale !== undefined ? { locale: config.environment.locale } : {}),
      ...(config.environment?.timezone !== undefined
        ? { timezone: config.environment.timezone }
        : {}),
      ...(config.environment?.viewport !== undefined
        ? { viewport: { ...config.environment.viewport } }
        : {}),
      ...(config.environment?.online !== undefined ? { online: config.environment.online } : {}),
      ...(config.environment?.route !== undefined
        ? { route: sanitizeRoute(config.environment.route, config.privacy?.route_patterns) }
        : {}),
    };

    this.buffer = new RingBuffer<StoredBreadcrumbEntry>(
      config.buffer_capacity ?? DEFAULT_RING_BUFFER_CAPACITY,
    );
    this.serialization = {
      naming_convention: config.serialization?.naming_convention ?? "snake_case",
      transform_custom_keys: config.serialization?.transform_custom_keys ?? false,
    };

    const privacy = config.privacy ?? {};
    this.privacyMode = privacy.mode ?? "key-only";
    this.keyPolicy = privacy.key_policy ?? "data-attr-only";
    this.routePatterns = privacy.route_patterns;
    this.keyResolverConfig = privacy;
    this.now = config.now ?? (() => Date.now());
    this.generateId = config.generate_id ?? defaultGenerateId;

    const pseudoCfg = privacy.pseudonymization;
    if (pseudoCfg?.enabled) {
      this.pseudonymizer = new Pseudonymizer({
        ...(pseudoCfg.salt_storage !== undefined ? { salt_storage: pseudoCfg.salt_storage } : {}),
        ...(pseudoCfg.rotation_interval_days !== undefined
          ? { rotation_interval_days: pseudoCfg.rotation_interval_days }
          : {}),
        now: this.now,
      });
    } else {
      this.pseudonymizer = null;
    }

    this.defaultScrubber = new DefaultScrubberPlugin({
      ...(privacy.strict_pan_without_luhn !== undefined
        ? { strict_pan_without_luhn: privacy.strict_pan_without_luhn }
        : {}),
      local_secrets: () => (this.pseudonymizer ? this.pseudonymizer.getLeakDetectionSecrets() : []),
      raw_subject_ids: () => Array.from(this.rawSubjectIds),
    });

    if (pseudoCfg?.initial_ids) {
      this.rememberRawSubjectIds(pseudoCfg.initial_ids);
      if (this.pseudonymizer) {
        this.pendingInitialIds = { ...pseudoCfg.initial_ids };
      }
    }

    const customScrubbers = (config.scrubbers ?? []).filter(
      (s) => s !== this.defaultScrubber,
    );
    this.scrubbers = [this.defaultScrubber, ...customScrubbers];

    this.autoDetectStateFlags = config.state_flags?.auto_detect ?? true;
    this.stateFlags = new StateFlagsRegistry({
      ...(config.state_flags?.allowed_flags !== undefined
        ? { allowed_flags: config.state_flags.allowed_flags }
        : {}),
      ...(config.state_flags?.initial !== undefined ? { initial: config.state_flags.initial } : {}),
    });
    if (config.state_flags?.initial) {
      for (const k of Object.keys(config.state_flags.initial)) {
        if (this.stateFlags.has(k)) {
          this.explicitStateFlags.add(k);
        }
      }
    }

    this.recorders = config.recorders ?? [];
    this.transport = config.transport;
    this.currentRoute = this.baseEnvironment.route;
  }

  private createRecorderContext(): RecorderContext {
    return {
      record: (input: BreadcrumbInput) => {
        this.recordBreadcrumb(input);
      },
      captureError: (error: unknown, context?: { target_key?: SemanticKey; route?: string }) => {
        void this.captureError(error, context);
      },
      sanitizeRoute: (rawUrl: string) => sanitizeRoute(rawUrl, this.routePatterns),
      resolveTargetKey: (element: KeyResolverElement) =>
        resolveTargetKey(element, {
          key_policy: this.keyPolicy,
          ...(this.keyResolverConfig.unkeyed_behavior !== undefined
            ? { unkeyed_behavior: this.keyResolverConfig.unkeyed_behavior }
            : {}),
          ...(this.keyResolverConfig.allowed_keys !== undefined
            ? { allowed_keys: this.keyResolverConfig.allowed_keys }
            : {}),
          ...(this.keyResolverConfig.allowed_key_prefixes !== undefined
            ? { allowed_key_prefixes: this.keyResolverConfig.allowed_key_prefixes }
            : {}),
        }),
    };
  }

  start(): void {
    if (this.started) {
      return;
    }
    this.started = true;
    const ctx = this.createRecorderContext();
    for (const recorder of this.recorders) {
      recorder.start(ctx);
    }
  }

  stop(): void {
    if (!this.started) {
      return;
    }
    this.started = false;
    for (const recorder of this.recorders) {
      recorder.stop();
    }
  }

  recordBreadcrumb(input: BreadcrumbInput): Breadcrumb {
    if (!ACTION_RE.test(input.action)) {
      throw new Error(`Invalid breadcrumb action: "${input.action}"`);
    }
    if (!SEMANTIC_KEY_RE.test(input.target_key)) {
      throw new Error(`Invalid breadcrumb target_key: "${input.target_key}"`);
    }

    this.seq += 1;
    const sanitizedRoute =
      input.route !== undefined ? sanitizeRoute(input.route, this.routePatterns) : undefined;
    // Only navigation breadcrumbs (and explicit setRoute()) update active page route.
    if (sanitizedRoute !== undefined && input.type === "navigation") {
      this.currentRoute = sanitizedRoute;
    }

    const rawCrumb: Breadcrumb = {
      seq: this.seq,
      ts: toIsoUtc(this.now()),
      type: input.type,
      action: input.action,
      target_key: input.target_key,
      ...(input.target_source !== undefined ? { target_source: input.target_source } : {}),
      ...(sanitizedRoute !== undefined ? { route: sanitizedRoute } : {}),
      ...(input.http_method !== undefined ? { http_method: input.http_method } : {}),
      ...(input.http_status !== undefined ? { http_status: input.http_status } : {}),
      ...(input.duration_ms !== undefined ? { duration_ms: input.duration_ms } : {}),
      ...(input.meta !== undefined ? { meta: input.meta } : {}),
    };

    // Pre-storage fail-closed scrubbing barrier before entering RingBuffer.
    const scrubbed = runScrubbersFailClosed(rawCrumb, this.scrubbers);
    const cleanedCrumb = scrubbed.value;
    if (cleanedCrumb.meta !== undefined) {
      if (Object.keys(cleanedCrumb.meta).length === 0) {
        delete cleanedCrumb.meta;
      } else {
        cleanedCrumb.meta = clampFlatSafeMap(cleanedCrumb.meta);
      }
    }

    this.buffer.push({
      breadcrumb: cleanedCrumb,
      redaction_count: scrubbed.redaction_count,
      redacted_rules: scrubbed.redacted_rules,
    });

    return structuredClone(cleanedCrumb);
  }

  async captureError(
    error: unknown,
    context: { target_key?: SemanticKey; route?: string } = {},
  ): Promise<CapturedErrorResult> {
    const normalized = normalizeError(error);
    const scrubbed = runScrubbersFailClosed(normalized, this.scrubbers);
    const sanitizedError: SanitizedError = {
      ...scrubbed.value,
      name: scrubbed.value.name.slice(0, 128),
      message: scrubbed.value.message.slice(0, 512),
      ...(scrubbed.value.stack_frames !== undefined
        ? {
            stack_frames: scrubbed.value.stack_frames
              .slice(0, 30)
              .map((f) => normalizeStackFrame(f)),
          }
        : {}),
    };

    const route =
      context.route !== undefined
        ? sanitizeRoute(context.route, this.routePatterns)
        : this.currentRoute;
    const targetKey =
      context.target_key !== undefined && SEMANTIC_KEY_RE.test(context.target_key)
        ? context.target_key
        : "runtime.error";

    // Store synchronously before awaiting SHA-256 so ErrorRecorder -> buildReport sees it immediately.
    this.lastCapturedError = {
      error: sanitizedError,
      target_key: targetKey,
      ...(route !== undefined ? { route } : {}),
      redaction_count: scrubbed.redaction_count,
      redacted_rules: scrubbed.redacted_rules,
    };

    this.recordBreadcrumb({
      type: "error",
      action: "error.captured",
      target_key: targetKey,
      ...(route !== undefined ? { route } : {}),
    });

    const fingerprint = await computeErrorFingerprint({
      error: sanitizedError,
      ...(route !== undefined ? { route } : {}),
      target_key: targetKey,
    });

    return {
      error: structuredClone(sanitizedError),
      error_fingerprint: fingerprint,
    };
  }

  setRoute(rawRoute: string): ParameterizedRoute {
    const sanitized = sanitizeRoute(rawRoute, this.routePatterns);
    this.currentRoute = sanitized;
    return sanitized;
  }

  setStateFlag(key: string, value: boolean | string): boolean {
    const accepted = this.stateFlags.set(key, value);
    if (accepted) {
      this.explicitStateFlags.add(key);
    }
    return accepted;
  }

  private rememberRawSubjectIds(ids: PseudonymousIdsInput): void {
    const candidates = [ids.user_id, ids.tenant_id, ids.entity_id, ids.device_id];
    for (const raw of candidates) {
      if (typeof raw !== "string") {
        continue;
      }
      const trimmed = raw.trim();
      if (trimmed.length === 0) {
        continue;
      }
      if (!this.rawSubjectIds.has(trimmed) && this.rawSubjectIds.size >= 64) {
        const oldest = this.rawSubjectIds.values().next().value;
        if (oldest !== undefined) {
          this.rawSubjectIds.delete(oldest);
        }
      }
      this.rawSubjectIds.add(trimmed);
    }
  }

  async setPseudonymousIds(ids: PseudonymousIdsInput): Promise<PseudonymizedSubject> {
    this.rememberRawSubjectIds(ids);
    if (!this.pseudonymizer) {
      throw new Error("Pseudonymization is not enabled in Reporter privacy config");
    }
    this.pendingInitialIds = undefined;
    const derived = await this.pseudonymizer.pseudonymizeSubject(ids);
    this.subject = derived;
    return { ...derived };
  }

  async rotatePseudonymSalt(): Promise<{ epoch: string }> {
    if (!this.pseudonymizer) {
      throw new Error("Pseudonymization is not enabled in Reporter privacy config");
    }
    const result = await this.pseudonymizer.rotateSalt();
    this.subject = { salt_epoch: result.epoch };
    return result;
  }

  private collectStateFlags(): StateFlags | undefined {
    const snapshot = this.stateFlags.toObject();
    if (this.autoDetectStateFlags) {
      const nav =
        typeof globalThis.navigator !== "undefined"
          ? (globalThis.navigator as { onLine?: unknown; deviceMemory?: unknown })
          : undefined;

      if (!this.explicitStateFlags.has("offline") && typeof nav?.onLine === "boolean") {
        snapshot.offline = !nav.onLine;
      }
      if (!this.explicitStateFlags.has("low_ram") && typeof nav?.deviceMemory === "number") {
        snapshot.low_ram = nav.deviceMemory <= 2;
      }
      if (!this.explicitStateFlags.has("app_version")) {
        snapshot.app_version = this.app.version;
      }
    }

    return Object.keys(snapshot).length > 0 ? snapshot : undefined;
  }

  getPrivacyMode(): PrivacyMode {
    return this.privacyMode;
  }

  getSerializationOptions(): SerializationOptions {
    return { ...this.serialization };
  }

  scrubNotePreview(text: string): ScrubResult<string> {
    const clamped = text.slice(0, 500);
    const result = runScrubbersFailClosed(clamped, this.scrubbers);
    return {
      value: result.value.slice(0, 500),
      redaction_count: result.redaction_count,
      redacted_rules: result.redacted_rules,
    };
  }

  async previewReport(input: BuildReportInput): Promise<ReportV1> {
    return this.buildReportInternal(input, false);
  }

  async buildReport(input: BuildReportInput): Promise<ReportV1> {
    return this.buildReportInternal(input, true);
  }

  private async buildReportInternal(input: BuildReportInput, emitEvent: boolean): Promise<ReportV1> {
    if (!SEMANTIC_KEY_RE.test(input.category)) {
      throw new Error(`Invalid report category: "${input.category}"`);
    }

    if (input.user_note !== undefined) {
      if (this.privacyMode === "key-only") {
        throw new Error('user_note is forbidden when privacy.mode is "key-only"');
      }
      if (input.user_note.length < 1 || input.user_note.length > 500) {
        throw new Error("user_note must have length between 1 and 500 characters");
      }
    }

    // Ensure persisted salt is loaded so local_salt_leak guards it even before setPseudonymousIds().
    if (this.pseudonymizer) {
      if (this.pendingInitialIds) {
        const initialIds = this.pendingInitialIds;
        this.pendingInitialIds = undefined;
        this.subject = await this.pseudonymizer.pseudonymizeSubject(initialIds);
      } else {
        await this.pseudonymizer.getCurrentEpoch();
      }
    }

    const entries = this.buffer.toArray();
    const breadcrumbs = entries.map((e) => structuredClone(e.breadcrumb));
    let totalRedactions = entries.reduce((sum, e) => sum + e.redaction_count, 0);
    const accumulatedRules: string[] = [];
    for (const entry of entries) {
      accumulatedRules.push(...entry.redacted_rules);
    }

    const resolvedRoute =
      input.route !== undefined
        ? sanitizeRoute(input.route, this.routePatterns)
        : this.currentRoute;

    const environment: ReportEnvironment = {
      ...this.baseEnvironment,
      ...(resolvedRoute !== undefined ? { route: resolvedRoute } : {}),
    };

    let errorBlock: SanitizedError | undefined;
    let errorTargetKey: SemanticKey | undefined;
    let errorRoute: ParameterizedRoute | undefined;

    if (input.error !== undefined) {
      errorBlock = normalizeError(input.error);
      errorTargetKey = "runtime.error";
      errorRoute = resolvedRoute;
    } else if (this.lastCapturedError !== undefined) {
      errorBlock = structuredClone(this.lastCapturedError.error);
      errorTargetKey = this.lastCapturedError.target_key;
      errorRoute = this.lastCapturedError.route ?? resolvedRoute;
      totalRedactions += this.lastCapturedError.redaction_count;
      accumulatedRules.push(...this.lastCapturedError.redacted_rules);
    }

    const stateFlags = this.collectStateFlags();
    const ticketRef =
      input.ticket_ref !== undefined ? normalizeTicketRef(input.ticket_ref) : undefined;

    const baseDraft: ReportV1 = {
      schema_version: "1.0",
      report_id: this.generateId(),
      created_at: toIsoUtc(this.now()),
      category: input.category,
      ...(input.user_note !== undefined ? { user_note: input.user_note } : {}),
      app: { ...this.app },
      ...(this.subject !== undefined ? { subject: { ...this.subject } } : {}),
      ...(stateFlags !== undefined ? { state_flags: stateFlags } : {}),
      breadcrumbs,
      environment,
      ...(errorBlock !== undefined ? { error: errorBlock } : {}),
      ...(ticketRef !== undefined ? { ticket_ref: ticketRef } : {}),
      ...(input.metadata !== undefined ? { metadata: structuredClone(input.metadata) } : {}),
      ...(input.attachments !== undefined
        ? { attachments: structuredClone(input.attachments) }
        : {}),
      privacy: mergePrivacyRedactions(
        {
          mode: this.privacyMode,
          scrubber_version: this.defaultScrubber.version,
          redaction_count: 0,
          key_policy: this.keyPolicy,
          ...(this.subject !== undefined ? { pseudonymized: true } : {}),
        },
        totalRedactions,
        accumulatedRules,
      ),
    };

    // First fail-closed scrubbing pass.
    const firstPass = runScrubbersFailClosed(baseDraft, this.scrubbers);
    let report = clampReportLengths({
      ...firstPass.value,
      privacy: mergePrivacyRedactions(
        firstPass.value.privacy,
        firstPass.redaction_count,
        firstPass.redacted_rules,
      ),
    });

    if (report.error !== undefined) {
      const fingerprint = await computeErrorFingerprint({
        error: report.error,
        ...(errorRoute !== undefined ? { route: errorRoute } : {}),
        ...(errorTargetKey !== undefined ? { target_key: errorTargetKey } : {}),
      });
      report = { ...report, error_fingerprint: fingerprint };
    }

    assertValidReport(report);
    if (emitEvent) {
      this.emit("report:built", { report: structuredClone(report) });
    }
    return report;
  }

  async submitReport(input: BuildReportInput): Promise<ReportSubmissionResult> {
    const builtReport = await this.buildReport(input);

    // Second fail-closed scrubbing pass immediately pre-transport.
    const secondPass = runScrubbersFailClosed(builtReport, this.scrubbers);
    let reportToSend = clampReportLengths({
      ...secondPass.value,
      privacy: mergePrivacyRedactions(
        secondPass.value.privacy,
        secondPass.redaction_count,
        secondPass.redacted_rules,
      ),
    });

    if (reportToSend.error !== undefined && !sameErrorShape(builtReport.error, reportToSend.error)) {
      const fingerprint = await computeErrorFingerprint({
        error: reportToSend.error,
        ...(reportToSend.environment.route !== undefined
          ? { route: reportToSend.environment.route }
          : {}),
        target_key: "runtime.error",
      });
      reportToSend = { ...reportToSend, error_fingerprint: fingerprint };
    }

    // Dry-run guarantee: refuse to transmit if any residual leak remains after custom scrubbers.
    const verification = this.defaultScrubber.scrub(reportToSend);
    if (verification.redaction_count > 0) {
      throw new ScrubberFailureError(
        this.defaultScrubber.name,
        `residual sensitive data detected pre-transport (${verification.redacted_rules.join(", ")})`,
      );
    }

    assertValidReport(reportToSend);

    const ctx: TransportContext = {
      idempotency_key: reportToSend.report_id,
      attempt: 1,
      serialization: this.serialization,
    };

    const result = await this.transport.send(reportToSend, ctx);
    const finalReport =
      result.ticket_ref !== undefined
        ? attachTicketRef(reportToSend, result.ticket_ref)
        : reportToSend;

    if (result.ok) {
      this.emit("report:sent", { report: structuredClone(finalReport), result });
    } else if (result.queued) {
      this.emit("report:queued", { report: structuredClone(finalReport), result });
    } else {
      this.emit("report:failed", { report: structuredClone(finalReport), result });
    }

    return {
      ...result,
      report: finalReport,
    };
  }

  async flushQueue(options?: FlushOptions): Promise<FlushResult> {
    const result: FlushResult = isFlushableTransport(this.transport)
      ? options !== undefined
        ? await this.transport.flush(options)
        : await this.transport.flush()
      : { sent: 0, failed: 0, remaining: 0 };
    this.emit("queue:flushed", result);
    return result;
  }

  getSnapshot(): readonly Breadcrumb[] {
    return this.buffer.toArray().map((entry) => structuredClone(entry.breadcrumb));
  }

  clearBreadcrumbs(): void {
    this.buffer.clear();
    this.lastCapturedError = undefined;
  }

  clear(): void {
    this.buffer.clear();
    this.lastCapturedError = undefined;
    this.rawSubjectIds.clear();
    this.pendingInitialIds = undefined;
    this.subject = undefined;
  }

  destroy(): void {
    this.stop();
    this.clear();
    this.listeners.clear();
  }

  on<K extends ReporterEventName>(event: K, handler: ReporterEventHandler<K>): () => void {
    let set = this.listeners.get(event);
    if (!set) {
      set = new Set<(payload: unknown) => void>();
      this.listeners.set(event, set);
    }
    const wrapped = handler as (payload: unknown) => void;
    set.add(wrapped);

    return () => {
      set.delete(wrapped);
    };
  }

  private emit<K extends ReporterEventName>(event: K, payload: ReporterEventPayloads[K]): void {
    const set = this.listeners.get(event);
    if (!set) {
      return;
    }
    for (const handler of set) {
      handler(payload);
    }
  }
}

export function createReporter(config: ReporterConfig): Reporter {
  return new Reporter(config);
}
