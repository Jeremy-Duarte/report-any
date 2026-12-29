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
  const framePart = topFrame ? `${topFrame.file}:${topFrame.fn ?? ""}` : "no_frame";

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
