export * from "./types.js";
export { serializeReport, normalizeReportKeys } from "./serialization.js";
export {
  RingBuffer,
  DEFAULT_RING_BUFFER_CAPACITY,
  MAX_RING_BUFFER_CAPACITY,
} from "./ring-buffer.js";
export { validateReport, validateTicketRef, assertValidReport } from "./validator.js";
export { computeErrorFingerprint, normalizeErrorMessage } from "./fingerprint.js";
export { StateFlagsRegistry, BUILTIN_STATE_FLAG_RULES } from "./state-flags.js";
export { normalizeTicketRef, attachTicketRef } from "./ticket-ref.js";
export {
  utf8Encode,
  bytesToHex,
  hexToBytes,
  sha256Hex,
  hmacSha256Hex,
  timingSafeEqualHex,
  signWebhookPayload,
} from "./crypto/hmac.js";
export {
  ScrubberFailureError,
  FORBIDDEN_NORMALIZED_KEYS,
  FORBIDDEN_KEY_RE,
  SEMANTIC_KEY_RE,
  SEMVER_RE,
  PARAMETERIZED_ROUTE_RE,
  PSEUDONYM_TOKEN_RE,
  normalizeKeyForForbiddenCheck,
  isForbiddenKey,
  runScrubbersFailClosed,
} from "./privacy/invariants.js";
export {
  resolveTargetKey,
  isEditableElement,
  isSensitiveElement,
} from "./privacy/key-resolver.js";
export { sanitizeRoute } from "./privacy/route-sanitizer.js";
export {
  DefaultScrubberPlugin,
  isValidLuhn,
  scrubReport,
} from "./privacy/default-scrubber.js";
export {
  DEFAULT_SALT_ROTATION_DAYS,
  LOCAL_STORAGE_SALT_KEY,
  formatSaltEpoch,
  generateSaltRecord,
  isSaltExpired,
  MemorySaltAdapter,
  LocalStorageSaltAdapter,
  type StorageLike,
} from "./privacy/salt-storage.js";
export { Pseudonymizer } from "./privacy/pseudonymizer.js";
export { MemoryStorageAdapter } from "./storage/memory-storage.js";
