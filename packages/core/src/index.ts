export * from "./types.js";
export { serializeReport, normalizeReportKeys } from "./serialization.js";
export {
  RingBuffer,
  DEFAULT_RING_BUFFER_CAPACITY,
  MAX_RING_BUFFER_CAPACITY,
} from "./ring-buffer.js";
export { validateReport, validateTicketRef, assertValidReport } from "./validator.js";
export {
  computeErrorFingerprint,
  normalizeErrorMessage,
  normalizeStackFileForFingerprint,
  normalizeStackFrame,
  normalizeStackFunctionName,
  isInAppStackFile,
} from "./fingerprint.js";
export { StateFlagsRegistry, BUILTIN_STATE_FLAG_RULES } from "./state-flags.js";
export { normalizeTicketRef, attachTicketRef } from "./ticket-ref.js";
export {
  utf8Encode,
  bytesToHex,
  hexToBytes,
  sha256Hex,
  hmacSha256Hex,
  timingSafeEqualBytes,
  timingSafeEqualHex,
  signWebhookPayload,
} from "./crypto/hmac.js";
export {
  ScrubberFailureError,
  FORBIDDEN_NORMALIZED_KEYS,
  FORBIDDEN_KEY_SEGMENTS,
  FORBIDDEN_ADJACENT_PAIRS,
  FORBIDDEN_KEY_RE,
  SEMANTIC_KEY_RE,
  SEMVER_RE,
  PARAMETERIZED_ROUTE_RE,
  PSEUDONYM_TOKEN_RE,
  splitKeySegments,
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
export {
  LocalStorageAdapter,
  DEFAULT_LOCAL_STORAGE_QUEUE_KEY,
} from "./storage/local-storage.js";
export {
  IndexedDbStorageAdapter,
  DEFAULT_INDEXEDDB_NAME,
  DEFAULT_INDEXEDDB_STORE,
} from "./storage/indexeddb-storage.js";
export {
  OfflineQueue,
  DEFAULT_OFFLINE_QUEUE_MAX_ITEMS,
  DEFAULT_OFFLINE_QUEUE_MAX_TOTAL_BYTES,
  DEFAULT_OFFLINE_QUEUE_MAX_REPORT_BYTES,
  DEFAULT_OFFLINE_QUEUE_BASE_BACKOFF_MS,
  DEFAULT_OFFLINE_QUEUE_MAX_BACKOFF_MS,
  DEFAULT_OFFLINE_QUEUE_MAX_ATTEMPTS,
  DEFAULT_OFFLINE_QUEUE_JITTER_RATIO,
} from "./offline-queue.js";
export { HttpWebhookTransport } from "./transports/http-webhook.js";
export { OfflineStorageTransport } from "./transports/offline-storage.js";
export { ConsoleTransport } from "./transports/console.js";
export { DomKeyOnlyRecorder } from "./recorders/dom-key-only.js";
export { NavigationRecorder } from "./recorders/navigation.js";
export { ErrorRecorder } from "./recorders/error.js";
export { NetworkMetaRecorder } from "./recorders/network-meta.js";
export {
  Reporter,
  createReporter,
  sanitizeStackFile,
  parseStackFrames,
  normalizeError,
  clampReportLengths,
} from "./reporter.js";
