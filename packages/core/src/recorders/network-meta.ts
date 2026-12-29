import { SEMANTIC_KEY_RE } from "../privacy/invariants.js";
import type {
  BreadcrumbInput,
  FetchHostLike,
  NetworkMetaRecorderOptions,
  ParameterizedRoute,
  RecorderContext,
  RecorderPlugin,
  SemanticKey,
} from "../types.js";

// This recorder NEVER reads request.body, response.body, text(), json(), headers, cookies,
// or query strings. It captures only http_method, sanitized route, http_status, and duration_ms.

type HttpMethod = NonNullable<BreadcrumbInput["http_method"]>;

const ALLOWED_HTTP_METHODS = new Set<HttpMethod>([
  "GET",
  "POST",
  "PUT",
  "PATCH",
  "DELETE",
  "HEAD",
  "OPTIONS",
]);

function apiTargetKey(route: ParameterizedRoute): SemanticKey {
  const trimmedPath = route.toLowerCase().replace(/^\/+|\/+$/g, "");
  if (trimmedPath.length === 0) {
    return "api.root";
  }

  const segments = trimmedPath.split("/").filter(Boolean);
  if (segments[0] === "api") {
    segments.shift();
    if (segments.length === 0) {
      return "api.root";
    }
  }

  const normalized = segments
    .join(".")
    .replace(/:/g, "")
    .replace(/[^a-z0-9._-]+/g, ".")
    .replace(/\.{2,}/g, ".")
    .replace(/^\.+|\.+$/g, "");

  const candidate = normalized.length > 0 ? `api.${normalized}` : "api.request";
  const truncated = candidate.slice(0, 128);
  return SEMANTIC_KEY_RE.test(truncated) ? truncated : "api.request";
}

function readRawUrl(input: unknown): string {
  if (typeof input === "string") {
    return input;
  }
  if (input instanceof URL) {
    return input.href;
  }
  if (input !== null && typeof input === "object" && "url" in input) {
    const urlVal = (input as { url?: unknown }).url;
    if (typeof urlVal === "string") {
      return urlVal;
    }
  }
  return "/";
}

function readHttpMethod(input: unknown, init?: RequestInit): HttpMethod {
  let rawMethod: unknown = init?.method;
  if (
    rawMethod === undefined &&
    input !== null &&
    typeof input === "object" &&
    !(input instanceof URL) &&
    "method" in input
  ) {
    rawMethod = (input as { method?: unknown }).method;
  }
  if (typeof rawMethod === "string") {
    const upper = rawMethod.toUpperCase() as HttpMethod;
    if (ALLOWED_HTTP_METHODS.has(upper)) {
      return upper;
    }
  }
  return "GET";
}

function clampStatus(status: unknown): number {
  if (typeof status !== "number" || !Number.isFinite(status)) {
    return 0;
  }
  return Math.min(599, Math.max(0, Math.round(status)));
}

function shouldIgnore(rawUrl: string, patterns: readonly (string | RegExp)[]): boolean {
  for (const pattern of patterns) {
    if (typeof pattern === "string") {
      if (rawUrl.includes(pattern)) {
        return true;
      }
    } else if (pattern.test(rawUrl)) {
      return true;
    }
  }
  return false;
}

export class NetworkMetaRecorder implements RecorderPlugin {
  public readonly name = "network-meta";
  private readonly explicitHost: FetchHostLike | undefined;
  private readonly now: () => number;
  private readonly ignoreUrls: readonly (string | RegExp)[];
  private activeHost: FetchHostLike | null = null;
  private originalFetch: typeof globalThis.fetch | null = null;
  private wrappedFetch: typeof globalThis.fetch | null = null;

  constructor(options: NetworkMetaRecorderOptions = {}) {
    this.explicitHost = options.host;
    this.now = options.now ?? (() => Date.now());
    this.ignoreUrls = options.ignore_urls ?? [];
  }

  start(ctx: RecorderContext): void {
    if (this.activeHost !== null) {
      return;
    }

    const host =
      this.explicitHost ??
      (typeof globalThis.fetch === "function" ? (globalThis as FetchHostLike) : undefined);
    if (!host || typeof host.fetch !== "function") {
      return;
    }

    const originalFetch = host.fetch;
    this.activeHost = host;
    this.originalFetch = originalFetch;

    const nowFn = this.now;
    const ignoreUrls = this.ignoreUrls;

    const wrapped: typeof globalThis.fetch = async (input, init) => {
      const rawUrl = readRawUrl(input);
      if (shouldIgnore(rawUrl, ignoreUrls)) {
        return originalFetch.call(host, input, init);
      }

      const method = readHttpMethod(input, init);
      const route = ctx.sanitizeRoute(rawUrl);
      const startMs = nowFn();

      try {
        const response = await originalFetch.call(host, input, init);
        const durationMs = Math.min(3_600_000, Math.max(0, Math.round(nowFn() - startMs)));
        const status = clampStatus(response.status);
        ctx.record({
          type: "network",
          action: "http.request",
          target_key: apiTargetKey(route),
          target_source: "api",
          route,
          http_method: method,
          http_status: status,
          duration_ms: durationMs,
        });
        return response;
      } catch (err) {
        const durationMs = Math.min(3_600_000, Math.max(0, Math.round(nowFn() - startMs)));
        ctx.record({
          type: "network",
          action: "http.request",
          target_key: apiTargetKey(route),
          target_source: "api",
          route,
          http_method: method,
          http_status: 0,
          duration_ms: durationMs,
        });
        throw err;
      }
    };

    this.wrappedFetch = wrapped;
    host.fetch = wrapped;
  }

  stop(): void {
    if (this.activeHost === null) {
      return;
    }
    if (this.originalFetch !== null && this.activeHost.fetch === this.wrappedFetch) {
      this.activeHost.fetch = this.originalFetch;
    }
    this.wrappedFetch = null;
    this.originalFetch = null;
    this.activeHost = null;
  }
}
