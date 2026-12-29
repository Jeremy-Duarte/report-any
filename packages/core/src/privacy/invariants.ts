import type { ScrubResult, ScrubberPlugin } from "../types.js";

export const SEMANTIC_KEY_RE = /^[a-z][a-z0-9._:-]{0,127}$/;
export const SEMVER_RE = /^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?(\+[0-9A-Za-z.-]+)?$/;
export const PARAMETERIZED_ROUTE_RE = /^\/[a-zA-Z0-9._~/:*-]{0,255}$/;
export const PSEUDONYM_TOKEN_RE = /^[a-z]{2,4}_[0-9a-f]{8,16}$/;
export const UUID_V4_OR_V7_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[47][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
export const ISO_UTC_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/;
export const SAFE_METADATA_KEY_RE = /^[a-zA-Z][a-zA-Z0-9._-]{0,63}$/;
export const SAFE_STATE_FLAG_KEY_RE = /^[a-z][a-z0-9_]{0,47}$/;
export const SAFE_STATE_FLAG_STRING_RE = /^[a-zA-Z0-9._-]{1,32}$/;
export const ERROR_FINGERPRINT_RE = /^[a-f0-9]{32,64}$/;
export const SHA256_HEX_RE = /^[a-f0-9]{64}$/;
export const BUILD_ID_RE = /^[a-zA-Z0-9._-]{1,64}$/;
export const FAMILY_RE = /^[a-zA-Z0-9._ -]{1,32}$/;
export const LOCALE_RE = /^[a-z]{2,3}(-[A-Za-z0-9]{2,8})?$/;
export const TIMEZONE_RE = /^[A-Za-z0-9_+./-]{1,64}$/;
export const ERROR_CODE_RE = /^[A-Za-z0-9._:-]{1,64}$/;
export const ACTION_RE = /^[a-z][a-z0-9._-]{0,63}$/;
export const SALT_EPOCH_RE = /^[a-zA-Z0-9._-]{1,32}$/;
export const REDACTED_RULE_RE = /^[a-z][a-z0-9_]{1,47}$/;
export const TICKET_ID_RE = /^[A-Za-z0-9._#:/-]{1,64}$/;
export const HTTPS_CANONICAL_URL_RE = /^https:\/\/[^?#\s]{1,512}$/;
export const ATTACHMENT_ID_RE = /^[a-zA-Z0-9._-]{1,64}$/;
export const MIME_TYPE_RE = /^[a-z0-9.+-]+\/[a-z0-9.+-]+$/;
export const STORAGE_URI_RE = /^[a-z][a-z0-9+.-]*:\/\/[^?#\s]{1,512}$/;

export const FORBIDDEN_NORMALIZED_KEYS: ReadonlySet<string> = new Set([
  "value",
  "innertext",
  "textcontent",
  "innerhtml",
  "outerhtml",
  "placeholder",
  "password",
  "passwd",
  "pwd",
  "pin",
  "cvv",
  "cvc",
  "token",
  "accesstoken",
  "refreshtoken",
  "idtoken",
  "secret",
  "clientsecret",
  "apikey",
  "salt",
  "localsalt",
  "rawuserid",
  "rawtenantid",
  "rawentityid",
  "authorization",
  "auth",
  "cookie",
  "setcookie",
  "query",
  "querystring",
  "search",
  "rawurl",
  "href",
  "body",
  "payload",
  "requestbody",
  "responsebody",
  "headers",
  "amount",
  "price",
  "total",
  "subtotal",
  "tax",
  "discount",
  "balance",
  "salary",
  "email",
  "mail",
  "phone",
  "mobile",
  "tel",
  "pan",
  "cardnumber",
  "ssn",
  "dni",
  "ruc",
]);

export const MONETARY_NORMALIZED_KEYS: ReadonlySet<string> = new Set([
  "amount",
  "price",
  "total",
  "subtotal",
  "tax",
  "discount",
  "balance",
  "salary",
]);

export const SALT_NORMALIZED_KEYS: ReadonlySet<string> = new Set(["salt", "localsalt"]);

export const FORBIDDEN_KEY_RE =
  /^([vV][aA][lL][uU][eE]|[iI][nN][nN][eE][rR][_-]?[tT][eE][xX][tT]|[tT][eE][xX][tT][_-]?[cC][oO][nN][tT][eE][nN][tT]|[iI][nN][nN][eE][rR][_-]?[hH][tT][mM][lL]|[oO][uU][tT][eE][rR][_-]?[hH][tT][mM][lL]|[pP][lL][aA][cC][eE][hH][oO][lL][dD][eE][rR]|[pP][aA][sS][sS][wW][oO][rR][dD]|[pP][aA][sS][sS][wW][dD]|[pP][wW][dD]|[pP][iI][nN]|[cC][vV][vV]|[cC][vV][cC]|[tT][oO][kK][eE][nN]|[aA][cC][cC][eE][sS][sS][_-]?[tT][oO][kK][eE][nN]|[rR][eE][fF][rR][eE][sS][hH][_-]?[tT][oO][kK][eE][nN]|[iI][dD][_-]?[tT][oO][kK][eE][nN]|[sS][eE][cC][rR][eE][tT]|[cC][lL][iI][eE][nN][tT][_-]?[sS][eE][cC][rR][eE][tT]|[aA][pP][iI][_-]?[kK][eE][yY]|[sS][aA][lL][tT]|[lL][oO][cC][aA][lL][_-]?[sS][aA][lL][tT]|[rR][aA][wW][_-]?[uU][sS][eE][rR][_-]?[iI][dD]|[rR][aA][wW][_-]?[tT][eE][nN][aA][nN][tT][_-]?[iI][dD]|[rR][aA][wW][_-]?[eE][nN][tT][iI][tT][yY][_-]?[iI][dD]|[aA][uU][tT][hH][oO][rR][iI][zZ][aA][tT][iI][oO][nN]|[aA][uU][tT][hH]|[cC][oO][oO][kK][iI][eE]|[sS][eE][tT][_-]?[cC][oO][oO][kK][iI][eE]|[qQ][uU][eE][rR][yY]|[qQ][uU][eE][rR][yY][_-]?[sS][tT][rR][iI][nN][gG]|[sS][eE][aA][rR][cC][hH]|[rR][aA][wW][_-]?[uU][rR][lL]|[hH][rR][eE][fF]|[bB][oO][dD][yY]|[pP][aA][yY][lL][oO][aA][dD]|[rR][eE][qQ][uU][eE][sS][tT][_-]?[bB][oO][dD][yY]|[rR][eE][sS][pP][oO][nN][sS][eE][_-]?[bB][oO][dD][yY]|[hH][eE][aA][dD][eE][rR][sS]|[aA][mM][oO][uU][nN][tT]|[pP][rR][iI][cC][eE]|[tT][oO][tT][aA][lL]|[sS][uU][bB][tT][oO][tT][aA][lL]|[tT][aA][xX]|[dD][iI][sS][cC][oO][uU][nN][tT]|[bB][aA][lL][aA][nN][cC][eE]|[sS][aA][lL][aA][rR][yY]|[eE][mM][aA][iI][lL]|[mM][aA][iI][lL]|[pP][hH][oO][nN][eE]|[mM][oO][bB][iI][lL][eE]|[tT][eE][lL]|[pP][aA][nN]|[cC][aA][rR][dD][_-]?[nN][uU][mM][bB][eE][rR]|[sS][sS][nN]|[dD][nN][iI]|[rR][uU][cC])$/;

export function normalizeKeyForForbiddenCheck(key: string): string {
  return key.replace(/[_-]/g, "").toLowerCase();
}

export function isForbiddenKey(key: string): boolean {
  return FORBIDDEN_NORMALIZED_KEYS.has(normalizeKeyForForbiddenCheck(key));
}

export function isMonetaryForbiddenKey(key: string): boolean {
  return MONETARY_NORMALIZED_KEYS.has(normalizeKeyForForbiddenCheck(key));
}

export function isSaltForbiddenKey(key: string): boolean {
  return SALT_NORMALIZED_KEYS.has(normalizeKeyForForbiddenCheck(key));
}

export class ScrubberFailureError extends Error {
  public readonly scrubber_name: string;

  constructor(scrubberName: string, message: string, cause?: unknown) {
    super(
      `Scrubber "${scrubberName}" failed closed: ${message}`,
      cause !== undefined ? { cause } : undefined,
    );
    this.name = "ScrubberFailureError";
    this.scrubber_name = scrubberName;
  }
}

export function runScrubbersFailClosed<T>(
  input: T,
  scrubbers: readonly ScrubberPlugin[],
): ScrubResult<T> {
  if (scrubbers.length === 0) {
    throw new ScrubberFailureError("pipeline", "at least one scrubber is required");
  }

  let current: T = input;
  let totalRedactions = 0;
  const rulesSet = new Set<string>();

  for (const scrubber of scrubbers) {
    if (!scrubber || typeof scrubber.scrub !== "function") {
      throw new ScrubberFailureError("unknown", "invalid scrubber plugin instance");
    }

    let result: ScrubResult<T>;
    try {
      result = scrubber.scrub(current);
    } catch (err) {
      if (err instanceof ScrubberFailureError) {
        throw err;
      }
      throw new ScrubberFailureError(
        scrubber.name || "unknown",
        err instanceof Error ? err.message : String(err),
        err,
      );
    }

    if (
      result === null ||
      typeof result !== "object" ||
      typeof result.redaction_count !== "number" ||
      !Number.isInteger(result.redaction_count) ||
      result.redaction_count < 0 ||
      !Array.isArray(result.redacted_rules)
    ) {
      throw new ScrubberFailureError(scrubber.name || "unknown", "malformed ScrubResult returned");
    }

    current = result.value;
    totalRedactions += result.redaction_count;
    for (const rule of result.redacted_rules) {
      rulesSet.add(rule);
    }
  }

  return {
    value: current,
    redaction_count: totalRedactions,
    redacted_rules: Array.from(rulesSet),
  };
}
