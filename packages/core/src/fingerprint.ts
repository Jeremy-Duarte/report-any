import { sha256Hex } from "./crypto/hmac.js";
import type { ErrorFingerprintInput, StackFrame } from "./types.js";

const ISO_TIMESTAMP_RE =
  /\b\d{4}-\d{2}-\d{2}(?:[T\s]\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-]\d{2}:?\d{2})?)?\b/g;
const UUID_RE =
  /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi;
const JWT_RE = /\beyJ[A-Za-z0-9_-]+\.eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/g;
const HEX_HASH_RE = /\b[0-9a-f]{16,}\b/gi;
const LONG_TOKEN_RE = /\b[A-Za-z0-9_-]{24,}\b/g;
const NUMBER_RE = /\b\d+(?:\.\d+)?\b/g;

const OS_PATH_RE =
  /(?:\/home\/[^/\s"'`]+|\/Users\/[^/\s"'`]+|[A-Za-z]:[\\/]Users[\\/][^\\/\s"'`]+)/g;
const HTTP_ORIGIN_RE = /^https?:\/\/[^/\s?#]+/;
const ANONYMOUS_FN_RE =
  /^(?:async\s+)?(?:(?:[^\s.]+\.)*<?anonymous>?|\(anonymous(?:\s+function)?\))$/i;
const CHUNK_HASH_PRIMARY_RE =
  /^(.+)([.-])([A-Za-z0-9_]{7,64})((?:\.chunk)?\.(?:m?js|cjs|tsx?|jsx|css|wasm))$/;
const CHUNK_HASH_HYPHEN_RE =
  /^(.+)-([A-Za-z0-9_-]{8})(\.(?:m?js|cjs|css|wasm))$/;
const STANDARD_PREFIX_NUM_RE = /^(?:es|utf|sha|base|rfc|iso|v)\d+$/i;

export function sanitizeStackFile(rawFile: string): string {
  let cleaned = rawFile.trim();
  // Strip user:pass@ credentials when present in URL-like frames.
  cleaned = cleaned.replace(/^([a-zA-Z][a-zA-Z0-9+.-]*:\/\/)[^/@\s]+@/, "$1");
  // Strip query string and fragment.
  const qIdx = cleaned.indexOf("?");
  if (qIdx !== -1) {
    cleaned = cleaned.slice(0, qIdx);
  }
  const hIdx = cleaned.indexOf("#");
  if (hIdx !== -1) {
    cleaned = cleaned.slice(0, hIdx);
  }
  // Strip http(s)://host[:port] origin so fingerprints match across ports and origins.
  if (HTTP_ORIGIN_RE.test(cleaned)) {
    try {
      const parsed = new URL(cleaned);
      cleaned = parsed.pathname || "/";
    } catch {
      cleaned = cleaned.replace(HTTP_ORIGIN_RE, "") || "/";
    }
  }
  cleaned = cleaned.replace(OS_PATH_RE, "[REDACTED:user_path]");
  return cleaned.slice(0, 256);
}

export function isInAppStackFile(sanitizedFile: string): boolean {
  if (
    sanitizedFile.startsWith("node:") ||
    sanitizedFile.includes("node_modules") ||
    sanitizedFile.startsWith("internal/") ||
    sanitizedFile === "<anonymous>"
  ) {
    return false;
  }
  return true;
}

export function normalizeStackFunctionName(rawFn: string | undefined): string {
  if (typeof rawFn !== "string") {
    return "";
  }
  const trimmed = rawFn.trim();
  if (trimmed.length === 0 || ANONYMOUS_FN_RE.test(trimmed)) {
    return "";
  }
  return trimmed.slice(0, 128);
}

function isLikelyChunkHash(token: string): boolean {
  if (token.length < 7 || token.length > 64 || !/^[A-Za-z0-9_-]+$/.test(token)) {
    return false;
  }
  if (STANDARD_PREFIX_NUM_RE.test(token)) {
    return false;
  }
  const hasLower = /[a-z]/.test(token);
  const hasUpper = /[A-Z]/.test(token);
  const hasDigit = /\d/.test(token);
  if (/^[0-9a-f]{8,}$/i.test(token) && hasDigit) {
    return true;
  }
  if (hasLower && hasUpper) {
    return true;
  }
  if (hasUpper && hasDigit && token.length >= 8) {
    return true;
  }
  if (hasLower && hasDigit && token.length >= 8) {
    return true;
  }
  return false;
}

export function normalizeStackFileForFingerprint(rawFile: string): string {
  const sanitized = sanitizeStackFile(rawFile);
  const lastSlash = Math.max(sanitized.lastIndexOf("/"), sanitized.lastIndexOf("\\"));
  const dir = lastSlash >= 0 ? sanitized.slice(0, lastSlash + 1) : "";
  const base = lastSlash >= 0 ? sanitized.slice(lastSlash + 1) : sanitized;

  const primaryMatch = CHUNK_HASH_PRIMARY_RE.exec(base);
  if (primaryMatch) {
    const prefix = primaryMatch[1] ?? "";
    const sep = primaryMatch[2] ?? "";
    const token = primaryMatch[3] ?? "";
    const ext = primaryMatch[4] ?? "";
    if (isLikelyChunkHash(token)) {
      return `${dir}${prefix}${sep}<hash>${ext}`;
    }
  }

  const hyphenMatch = CHUNK_HASH_HYPHEN_RE.exec(base);
  if (hyphenMatch) {
    const prefix = hyphenMatch[1] ?? "";
    const token = hyphenMatch[2] ?? "";
    const ext = hyphenMatch[3] ?? "";
    if (token.includes("-") && isLikelyChunkHash(token)) {
      return `${dir}${prefix}-<hash>${ext}`;
    }
  }

  return sanitized;
}

export function normalizeStackFrame(frame: StackFrame): StackFrame {
  const file = sanitizeStackFile(frame.file);
  const fn = normalizeStackFunctionName(frame.fn);
  const line =
    typeof frame.line === "number" && Number.isInteger(frame.line) && frame.line >= 0
      ? frame.line
      : undefined;
  const column =
    typeof frame.column === "number" && Number.isInteger(frame.column) && frame.column >= 0
      ? frame.column
      : undefined;
  const inApp = typeof frame.in_app === "boolean" ? frame.in_app : isInAppStackFile(file);

  return {
    ...(fn.length > 0 ? { fn } : {}),
    file,
    ...(line !== undefined ? { line } : {}),
    ...(column !== undefined ? { column } : {}),
    in_app: inApp,
  };
}

export function normalizeErrorMessage(message: string): string {
  return message
    .trim()
    .replace(ISO_TIMESTAMP_RE, "<ts>")
    .replace(UUID_RE, "<uuid>")
    .replace(JWT_RE, "<token>")
    .replace(HEX_HASH_RE, "<hash>")
    .replace(LONG_TOKEN_RE, "<token>")
    .replace(NUMBER_RE, "<num>")
    .replace(/\s+/g, " ");
}

function selectTopFrame(frames: readonly StackFrame[] | undefined): StackFrame | undefined {
  if (!frames || frames.length === 0) {
    return undefined;
  }
  const inApp = frames.find((f) => f.in_app === true);
  return inApp ?? frames[0];
}

export async function computeErrorFingerprint(input: ErrorFingerprintInput): Promise<string> {
  const topFrame = selectTopFrame(input.error.stack_frames);
  const framePart = topFrame
    ? `${normalizeStackFileForFingerprint(topFrame.file)}:${normalizeStackFunctionName(topFrame.fn)}`
    : "no_frame";

  // Line and column are intentionally excluded so minor refactors keep the same fingerprint.
  const canonical = [
    "v1",
    input.route ?? "/:unknown",
    input.target_key ?? "unknown",
    input.error.name.trim(),
    normalizeErrorMessage(input.error.message),
    framePart,
  ].join("|");

  return sha256Hex(canonical);
}
