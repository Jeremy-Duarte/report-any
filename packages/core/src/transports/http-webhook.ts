import { signWebhookPayload, utf8Encode } from "../crypto/hmac.js";
import { normalizeReportKeys, serializeReport } from "../serialization.js";
import { normalizeTicketRef } from "../ticket-ref.js";
import type {
  HttpWebhookTransportConfig,
  ReportV1,
  SerializationOptions,
  TicketRef,
  TransportAdapter,
  TransportContext,
  TransportResult,
  WebhookHmacConfig,
} from "../types.js";

const DEFAULT_TIMEOUT_MS = 10_000;

const RESERVED_HEADERS = new Set([
  "content-type",
  "x-report-any-schema",
  "x-report-any-id",
  "x-report-any-naming",
  "x-report-any-timestamp",
  "x-report-any-key-id",
  "x-report-any-signature",
]);

function validateEndpoint(endpoint: string): string {
  let parsed: URL;
  try {
    parsed = new URL(endpoint);
  } catch {
    throw new Error(`Invalid webhook endpoint URL: "${endpoint}"`);
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error(`Webhook endpoint must use http:// or https://, got "${parsed.protocol}"`);
  }
  return endpoint;
}

function isRetryableStatus(status: number): boolean {
  return status === 408 || status === 429 || status >= 500;
}

function extractTicketRef(rawText: string): TicketRef | undefined {
  if (rawText.trim().length === 0) {
    return undefined;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    return undefined;
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    return undefined;
  }
  const body = parsed as Record<string, unknown>;
  const rawTicket = body.ticket_ref !== undefined ? body.ticket_ref : body.ticketRef;
  if (rawTicket === undefined || rawTicket === null || typeof rawTicket !== "object") {
    return undefined;
  }

  const normalizedWrapper = normalizeReportKeys({ ticketRef: rawTicket }) as Record<
    string,
    unknown
  >;
  const candidate = normalizedWrapper.ticket_ref;
  try {
    return normalizeTicketRef(candidate);
  } catch {
    return undefined;
  }
}

export class HttpWebhookTransport implements TransportAdapter {
  public readonly name = "http-webhook";
  private readonly endpoint: string;
  private readonly hmac: WebhookHmacConfig | undefined;
  private readonly serialization: SerializationOptions;
  private readonly timeoutMs: number;
  private readonly extraHeaders: Readonly<Record<string, string>>;
  private readonly customFetch: typeof globalThis.fetch | undefined;
  private readonly now: () => number;

  constructor(config: HttpWebhookTransportConfig) {
    this.endpoint = validateEndpoint(config.endpoint);
    this.hmac = config.hmac;
    this.serialization = {
      naming_convention: config.serialization?.naming_convention ?? "snake_case",
      transform_custom_keys: config.serialization?.transform_custom_keys ?? false,
    };
    this.timeoutMs = config.timeout_ms ?? DEFAULT_TIMEOUT_MS;
    if (!Number.isFinite(this.timeoutMs) || this.timeoutMs <= 0) {
      throw new RangeError("timeout_ms must be a positive finite number");
    }

    const sanitizedHeaders: Record<string, string> = {};
    if (config.headers) {
      for (const [k, v] of Object.entries(config.headers)) {
        if (!RESERVED_HEADERS.has(k.toLowerCase())) {
          sanitizedHeaders[k] = v;
        }
      }
    }
    this.extraHeaders = sanitizedHeaders;

    if (config.fetch !== undefined) {
      if (typeof config.fetch !== "function") {
        throw new Error("HttpWebhookTransport requires a fetch implementation");
      }
      this.customFetch = config.fetch === globalThis.fetch ? undefined : config.fetch;
    } else {
      if (typeof globalThis.fetch !== "function") {
        throw new Error("HttpWebhookTransport requires a fetch implementation");
      }
      this.customFetch = undefined;
    }
    this.now = config.now ?? (() => Date.now());
  }

  async send(report: ReportV1, ctx: TransportContext): Promise<TransportResult> {
    const effectiveSerialization: SerializationOptions = {
      naming_convention:
        ctx.serialization?.naming_convention ?? this.serialization.naming_convention ?? "snake_case",
      transform_custom_keys:
        ctx.serialization?.transform_custom_keys ??
        this.serialization.transform_custom_keys ??
        false,
    };
    const naming = effectiveSerialization.naming_convention ?? "snake_case";

    const serialized = serializeReport(report, effectiveSerialization);
    const rawBody = utf8Encode(JSON.stringify(serialized));
    const timestampSeconds = Math.floor(this.now() / 1000);

    const headers: Record<string, string> = {
      ...this.extraHeaders,
      "Content-Type": "application/json; charset=utf-8",
      "X-Report-Any-Schema": "1.0",
      "X-Report-Any-Id": report.report_id,
      "X-Report-Any-Naming": naming,
      "X-Report-Any-Timestamp": String(timestampSeconds),
    };

    if (this.hmac) {
      if (this.hmac.key_id !== undefined && this.hmac.key_id.length > 0) {
        headers["X-Report-Any-Key-Id"] = this.hmac.key_id;
      }
      headers["X-Report-Any-Signature"] = await signWebhookPayload(
        this.hmac.secret,
        timestampSeconds,
        report.report_id,
        rawBody,
      );
    }

    const controller = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, this.timeoutMs);

    const onExternalAbort = () => {
      controller.abort(ctx.signal?.reason);
    };
    if (ctx.signal) {
      if (ctx.signal.aborted) {
        clearTimeout(timer);
        return {
          ok: false,
          retryable: true,
          error_message: "Request aborted before send",
        };
      }
      ctx.signal.addEventListener("abort", onExternalAbort, { once: true });
    }

    try {
      const requestInit: RequestInit = {
        method: "POST",
        headers,
        body: rawBody,
        signal: controller.signal,
      };
      let response: Response;
      if (this.customFetch !== undefined) {
        const fetchFn = this.customFetch;
        response = await fetchFn(this.endpoint, requestInit);
      } else {
        if (typeof globalThis.fetch !== "function") {
          throw new Error("HttpWebhookTransport requires a fetch implementation");
        }
        response = await globalThis.fetch(this.endpoint, requestInit);
      }

      if (!response.ok) {
        return {
          ok: false,
          status_code: response.status,
          retryable: isRetryableStatus(response.status),
          error_message: `Webhook responded with HTTP ${response.status}`,
        };
      }

      const rawText = await response.text();
      const ticketRef = extractTicketRef(rawText);

      return {
        ok: true,
        status_code: response.status,
        retryable: false,
        ...(ticketRef !== undefined ? { ticket_ref: ticketRef } : {}),
      };
    } catch (err) {
      return {
        ok: false,
        retryable: true,
        error_message: timedOut
          ? `Webhook request timed out after ${this.timeoutMs}ms`
          : err instanceof Error
            ? err.message
            : String(err),
      };
    } finally {
      clearTimeout(timer);
      if (ctx.signal) {
        ctx.signal.removeEventListener("abort", onExternalAbort);
      }
    }
  }
}
