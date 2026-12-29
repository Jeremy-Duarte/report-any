import {
  PSEUDONYM_TOKEN_RE,
  isForbiddenKey,
  isMonetaryForbiddenKey,
  isSaltForbiddenKey,
  runScrubbersFailClosed,
} from "./invariants.js";
import type { DefaultScrubberOptions, ScrubResult, ScrubberPlugin } from "../types.js";

const DEFAULT_MAX_DEPTH = 6;

const JWT_RE = /eyJ[A-Za-z0-9_-]+\.eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g;
const BEARER_RE = /\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/gi;
const PAN_CANDIDATE_RE = /(?<![A-Za-z0-9])(?:\d[ -]?){12,18}\d(?![A-Za-z0-9])/g;
const EMAIL_RE = /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g;
const SECRET_KV_RE =
  /\b(password|passwd|pwd|secret|client[_-]?secret|api[_-]?key|access[_-]?token|refresh[_-]?token|id[_-]?token|token|cvv|cvc|pin|authorization)\b(\s*[:=]\s*)("[^"]*"|'[^']*'|[^\s&,;]+)/gi;
const SUBJECT_ID_KV_RE =
  /\b(user[_-]?id|tenant[_-]?id|entity[_-]?id|device[_-]?id|customer[_-]?id|account[_-]?id)(\s*[:=]\s*)("[^"\n]*"|'[^'\n]*'|[^\s,;'"&)}\]]+)/gi;
const QUERY_PARAM_RE = /\?[A-Za-z0-9_.-]+=[^?\s#]+/g;
const PHONE_CANDIDATE_RE = /(?<![A-Za-z0-9_.:-])(\+?\(?\d[\d\s().-]{5,18}\d)(?![A-Za-z0-9_.:-])/g;
const CURRENCY_RE =
  /(?:(?<![A-Za-z0-9])(?:\$|€|£|S\/)\s?\d+(?:[.,]\d{3})*(?:[.,]\d{1,2})?|\b(?:USD|PEN|EUR|MXN|COP|ARS|BRL|CLP)\s?\d+(?:[.,]\d{3})*(?:[.,]\d{1,2})?|\b\d+(?:[.,]\d{3})*(?:[.,]\d{1,2})?\s?(?:USD|PEN|EUR|MXN|COP|ARS|BRL|CLP)\b)/gi;
const OS_USER_PATH_RE =
  /(?:\/home\/[^/\s"'`]+|\/Users\/[^/\s"'`]+|[A-Za-z]:\\Users\\[^\\\s"'`]+)/g;

const ISO_DATE_ONLY_RE = /^\d{4}-\d{2}-\d{2}$/;
const SEMVER_ONLY_RE = /^\d+\.\d+\.\d+$/;
const UUID_ONLY_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const PSEUDONYM_VALUE_RE = /^(?:usr|tnt|ent|dev)_[0-9a-f]{8,16}$/i;
const CANONICAL_SUBJECT_KEYS = new Set([
  "user_token",
  "tenant_token",
  "entity_token",
  "device_token",
  "salt_epoch",
  "userToken",
  "tenantToken",
  "entityToken",
  "deviceToken",
  "saltEpoch",
]);
const CANONICAL_SUBJECT_TOKEN_KEYS = new Set([
  "user_token",
  "tenant_token",
  "entity_token",
  "device_token",
  "userToken",
  "tenantToken",
  "entityToken",
  "deviceToken",
]);

function escapeRegExp(literal: string): string {
  return literal.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function normalizeRawSubjectIds(rawIds: readonly string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of rawIds) {
    const trimmed = raw.trim();
    if (
      trimmed.length === 0 ||
      trimmed.startsWith("[REDACTED:") ||
      PSEUDONYM_TOKEN_RE.test(trimmed) ||
      seen.has(trimmed)
    ) {
      continue;
    }
    seen.add(trimmed);
    out.push(trimmed);
  }
  out.sort((a, b) => b.length - a.length);
  return out;
}

export function isValidLuhn(rawDigits: string): boolean {
  const digits = rawDigits.replace(/\D/g, "");
  if (digits.length < 13 || digits.length > 19) {
    return false;
  }
  if (/^(\d)\1+$/.test(digits)) {
    return false;
  }

  let sum = 0;
  let shouldDouble = false;
  for (let i = digits.length - 1; i >= 0; i -= 1) {
    let digit = Number.parseInt(digits[i] ?? "0", 10);
    if (shouldDouble) {
      digit *= 2;
      if (digit > 9) {
        digit -= 9;
      }
    }
    sum += digit;
    shouldDouble = !shouldDouble;
  }
  return sum % 10 === 0;
}

interface ScrubState {
  redactionCount: number;
  rules: Set<string>;
}

function recordRule(state: ScrubState, rule: string, count = 1): void {
  if (count > 0) {
    state.redactionCount += count;
    state.rules.add(rule);
  }
}

export class DefaultScrubberPlugin implements ScrubberPlugin {
  public readonly name = "default-scrubber";
  public readonly version = "1.0.0";

  private readonly strictPanWithoutLuhn: boolean;
  private readonly maxDepth: number;
  private readonly localSecretsProvider: (() => readonly string[]) | undefined;
  private readonly rawSubjectIdsProvider: (() => readonly string[]) | undefined;

  constructor(options: DefaultScrubberOptions = {}) {
    this.strictPanWithoutLuhn = options.strict_pan_without_luhn ?? false;
    this.maxDepth = options.max_depth ?? DEFAULT_MAX_DEPTH;
    this.localSecretsProvider = options.local_secrets;
    this.rawSubjectIdsProvider = options.raw_subject_ids;
  }

  scrub<T>(input: T): ScrubResult<T> {
    const state: ScrubState = { redactionCount: 0, rules: new Set<string>() };
    const secrets = this.localSecretsProvider ? this.localSecretsProvider() : [];
    const rawSubjectIds = this.rawSubjectIdsProvider
      ? normalizeRawSubjectIds(this.rawSubjectIdsProvider())
      : [];
    const value = this.scrubValue(
      input,
      state,
      new WeakSet<object>(),
      0,
      secrets,
      rawSubjectIds,
      undefined,
    ) as T;

    return {
      value,
      redaction_count: state.redactionCount,
      redacted_rules: Array.from(state.rules),
    };
  }

  private scrubString(
    raw: string,
    state: ScrubState,
    localSecrets: readonly string[],
    rawSubjectIds: readonly string[],
  ): string {
    let out = raw;

    // 10. local_salt_leak (run first so raw salt never matches a weaker pattern or escapes)
    for (const secret of localSecrets) {
      if (secret.length >= 8 && out.includes(secret)) {
        const occurrences = out.split(secret).length - 1;
        out = out.split(secret).join("[REDACTED:salt]");
        recordRule(state, "local_salt_leak", occurrences);
      }
    }

    // 11. subject_id (raw in-memory IDs registered via setPseudonymousIds / initial_ids)
    for (const rawId of rawSubjectIds) {
      if (rawId.length >= 4) {
        if (out.includes(rawId)) {
          const occurrences = out.split(rawId).length - 1;
          out = out.split(rawId).join("[REDACTED:subject_id]");
          recordRule(state, "subject_id", occurrences);
        }
      } else {
        const shortIdRe = new RegExp(
          `(?<![A-Za-z0-9_-])${escapeRegExp(rawId)}(?![A-Za-z0-9_-])`,
          "g",
        );
        out = out.replace(shortIdRe, () => {
          recordRule(state, "subject_id");
          return "[REDACTED:subject_id]";
        });
      }
    }

    // 1. jwt
    out = out.replace(JWT_RE, () => {
      recordRule(state, "jwt");
      return "[REDACTED:jwt]";
    });

    // 2. bearer
    out = out.replace(BEARER_RE, () => {
      recordRule(state, "bearer");
      return "Bearer [REDACTED:token]";
    });

    // 3. pan (Luhn-validated by default; optional strict mode without Luhn)
    out = out.replace(PAN_CANDIDATE_RE, (match) => {
      const digits = match.replace(/\D/g, "");
      if (digits.length < 13 || digits.length > 19) {
        return match;
      }
      if (/^(\d)\1+$/.test(digits)) {
        return match;
      }
      if (this.strictPanWithoutLuhn || isValidLuhn(digits)) {
        recordRule(state, "pan");
        return "[REDACTED:pan]";
      }
      return match;
    });

    // 4. email
    out = out.replace(EMAIL_RE, () => {
      recordRule(state, "email");
      return "[REDACTED:email]";
    });

    // 5. secret_kv (preserve placeholders emitted by earlier rules)
    out = out.replace(SECRET_KV_RE, (fullMatch, key: string, sep: string, val: string) => {
      const unquoted = val.replace(/^["']|["']$/g, "");
      if (unquoted.startsWith("[REDACTED:")) {
        return fullMatch;
      }
      recordRule(state, "secret_kv");
      return `${key}${sep}[REDACTED:secret]`;
    });

    // 12. subject_id_kv (defensive rule for unregistered user/tenant/entity/device/customer/account IDs)
    out = out.replace(SUBJECT_ID_KV_RE, (fullMatch, key: string, sep: string, val: string) => {
      const unquoted = val.replace(/^["']|["']$/g, "");
      if (unquoted.startsWith("[REDACTED:") || PSEUDONYM_VALUE_RE.test(unquoted)) {
        return fullMatch;
      }
      recordRule(state, "subject_id_kv");
      return `${key}${sep}[REDACTED:subject_id]`;
    });

    // 6. query_param
    out = out.replace(QUERY_PARAM_RE, () => {
      recordRule(state, "query_param");
      return "[REDACTED:query]";
    });

    // 7. phone (with guards preserving semver, ISO dates/timestamps, and UUIDs)
    out = out.replace(PHONE_CANDIDATE_RE, (match) => {
      const trimmed = match.trim();
      if (
        ISO_DATE_ONLY_RE.test(trimmed) ||
        SEMVER_ONLY_RE.test(trimmed) ||
        UUID_ONLY_RE.test(trimmed)
      ) {
        return match;
      }
      const digits = trimmed.replace(/\D/g, "");
      if (digits.length < 7 || digits.length > 15) {
        return match;
      }
      // Reject dotted version-like strings such as 10.28.100
      if (/^\d+(?:\.\d+){2,}$/.test(trimmed)) {
        return match;
      }
      recordRule(state, "phone");
      return "[REDACTED:phone]";
    });

    // 8. currency_amount
    out = out.replace(CURRENCY_RE, () => {
      recordRule(state, "currency_amount");
      return "[REDACTED:amount]";
    });

    // 9. os_user_path
    out = out.replace(OS_USER_PATH_RE, () => {
      recordRule(state, "os_user_path");
      return "[REDACTED:user_path]";
    });

    return out;
  }

  private scrubValue(
    value: unknown,
    state: ScrubState,
    seen: WeakSet<object>,
    depth: number,
    localSecrets: readonly string[],
    rawSubjectIds: readonly string[],
    parentKey: string | undefined,
  ): unknown {
    if (typeof value === "string") {
      return this.scrubString(value, state, localSecrets, rawSubjectIds);
    }

    if (value === null || typeof value !== "object") {
      return value;
    }

    if (seen.has(value)) {
      recordRule(state, "circular_ref");
      return "[REDACTED:circular]";
    }

    if (depth >= this.maxDepth) {
      recordRule(state, "max_depth");
      return "[REDACTED:max_depth]";
    }

    seen.add(value);
    try {
      if (Array.isArray(value)) {
        return value.map((item) =>
          this.scrubValue(item, state, seen, depth + 1, localSecrets, rawSubjectIds, parentKey),
        );
      }

      const out: Record<string, unknown> = {};
      for (const [key, val] of Object.entries(value)) {
        const allowCanonicalSubjectKey =
          (parentKey === "subject" && CANONICAL_SUBJECT_KEYS.has(key)) ||
          (CANONICAL_SUBJECT_TOKEN_KEYS.has(key) &&
            typeof val === "string" &&
            PSEUDONYM_TOKEN_RE.test(val));
        if (!allowCanonicalSubjectKey && isForbiddenKey(key)) {
          if (isSaltForbiddenKey(key)) {
            recordRule(state, "local_salt_leak");
          } else if (isMonetaryForbiddenKey(key)) {
            recordRule(state, "currency_amount");
          } else {
            recordRule(state, "secret_kv");
          }
          continue;
        }
        out[key] = this.scrubValue(
          val,
          state,
          seen,
          depth + 1,
          localSecrets,
          rawSubjectIds,
          key,
        );
      }
      return out;
    } finally {
      seen.delete(value);
    }
  }
}

export function scrubReport<T>(
  input: T,
  scrubbers: readonly ScrubberPlugin[] = [new DefaultScrubberPlugin()],
): ScrubResult<T> {
  return runScrubbersFailClosed(input, scrubbers);
}
