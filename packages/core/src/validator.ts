import {
  ACTION_RE,
  ATTACHMENT_ID_RE,
  BUILD_ID_RE,
  ERROR_CODE_RE,
  ERROR_FINGERPRINT_RE,
  FAMILY_RE,
  HTTPS_CANONICAL_URL_RE,
  ISO_UTC_RE,
  LOCALE_RE,
  MIME_TYPE_RE,
  PARAMETERIZED_ROUTE_RE,
  PSEUDONYM_TOKEN_RE,
  REDACTED_RULE_RE,
  SAFE_METADATA_KEY_RE,
  SAFE_STATE_FLAG_KEY_RE,
  SAFE_STATE_FLAG_STRING_RE,
  SALT_EPOCH_RE,
  SEMANTIC_KEY_RE,
  SEMVER_RE,
  SHA256_HEX_RE,
  STORAGE_URI_RE,
  TICKET_ID_RE,
  TIMEZONE_RE,
  UUID_V4_OR_V7_RE,
  isForbiddenKey,
} from "./privacy/invariants.js";
import { normalizeReportKeys } from "./serialization.js";
import type {
  ReportV1,
  ValidateReportOptions,
  ValidationIssue,
  ValidationResult,
} from "./types.js";

const ROOT_ALLOWED_KEYS = new Set([
  "schema_version",
  "report_id",
  "created_at",
  "category",
  "user_note",
  "app",
  "subject",
  "state_flags",
  "breadcrumbs",
  "environment",
  "error",
  "error_fingerprint",
  "ticket_ref",
  "metadata",
  "attachments",
  "privacy",
]);

const ROOT_REQUIRED_KEYS = [
  "schema_version",
  "report_id",
  "created_at",
  "category",
  "app",
  "breadcrumbs",
  "environment",
  "privacy",
] as const;

const APP_ALLOWED_KEYS = new Set(["name", "version", "environment", "build_id", "platform"]);
const APP_ENVS = new Set(["development", "staging", "production", "test"]);
const APP_PLATFORMS = new Set(["web", "electron", "tauri", "node", "bun", "mobile-webview"]);

const SUBJECT_ALLOWED_KEYS = new Set([
  "user_token",
  "tenant_token",
  "entity_token",
  "device_token",
  "salt_epoch",
]);

const STATE_PROFILES = new Set([
  "desktop",
  "tablet",
  "mobile",
  "kiosk",
  "pos-terminal",
  "headless",
  "low-end",
  "standard",
  "high-end",
]);

const BREADCRUMB_ALLOWED_KEYS = new Set([
  "seq",
  "ts",
  "type",
  "action",
  "target_key",
  "target_source",
  "route",
  "http_method",
  "http_status",
  "duration_ms",
  "meta",
]);
const BREADCRUMB_TYPES = new Set(["ui", "navigation", "network", "error", "lifecycle", "custom"]);
const TARGET_SOURCES = new Set(["data-ra-key", "name", "id", "route", "api", "anonymous"]);
const HTTP_METHODS = new Set(["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"]);

const ENV_ALLOWED_KEYS = new Set([
  "runtime",
  "os_family",
  "browser_family",
  "locale",
  "timezone",
  "viewport",
  "online",
  "route",
]);
const ENV_RUNTIMES = new Set(["browser", "node", "electron", "tauri", "bun"]);
const VIEWPORT_ALLOWED_KEYS = new Set(["width", "height"]);

const ERROR_ALLOWED_KEYS = new Set(["name", "message", "code", "stack_frames"]);
const FRAME_ALLOWED_KEYS = new Set(["fn", "file", "line", "column", "in_app"]);

const TICKET_ALLOWED_KEYS = new Set(["provider", "id", "url", "status", "linked_at", "meta"]);
const TICKET_PROVIDERS = new Set(["control-room", "github", "linear", "jira", "custom"]);
const TICKET_STATUSES = new Set([
  "open",
  "triaged",
  "in_progress",
  "resolved",
  "closed",
  "duplicate",
]);

const ATTACHMENT_ALLOWED_KEYS = new Set([
  "id",
  "kind",
  "mime_type",
  "size_bytes",
  "sha256",
  "storage_uri",
  "redacted",
]);
const ATTACHMENT_KINDS = new Set(["screenshot", "log", "trace", "diagnostic", "other"]);

const PRIVACY_ALLOWED_KEYS = new Set([
  "mode",
  "scrubber_version",
  "redaction_count",
  "redacted_rules",
  "key_policy",
  "pseudonymized",
]);
const PRIVACY_MODES = new Set(["key-only", "key-only-sanitized-note"]);
const KEY_POLICIES = new Set(["strict-allowlist", "data-attr-only"]);

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isValidIsoUtcDate(value: string): boolean {
  if (!ISO_UTC_RE.test(value)) {
    return false;
  }
  const datePart = value.slice(0, 10);
  const parts = datePart.split("-").map((p) => Number.parseInt(p, 10));
  const year = parts[0] ?? 0;
  const month = parts[1] ?? 0;
  const day = parts[2] ?? 0;
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) {
    return false;
  }
  return (
    parsed.getUTCFullYear() === year &&
    parsed.getUTCMonth() + 1 === month &&
    parsed.getUTCDate() === day
  );
}

function addIssue(errors: ValidationIssue[], path: string, message: string, rule: string): void {
  errors.push({ path, message, rule });
}

function checkAdditionalProperties(
  obj: Record<string, unknown>,
  allowed: ReadonlySet<string>,
  basePath: string,
  errors: ValidationIssue[],
): void {
  for (const key of Object.keys(obj)) {
    if (!allowed.has(key)) {
      addIssue(errors, `${basePath}.${key}`, `additional property "${key}" is not allowed`, "additionalProperties");
    }
  }
}

function checkRequiredProperties(
  obj: Record<string, unknown>,
  required: readonly string[],
  basePath: string,
  errors: ValidationIssue[],
): void {
  for (const key of required) {
    if (!(key in obj) || obj[key] === undefined) {
      addIssue(errors, `${basePath}.${key}`, `required property "${key}" is missing`, "required");
    }
  }
}

function checkPatternString(
  value: unknown,
  pattern: RegExp,
  path: string,
  rule: string,
  errors: ValidationIssue[],
): void {
  if (typeof value !== "string" || !pattern.test(value)) {
    addIssue(errors, path, `must be a string matching ${rule}`, rule);
  }
}

function checkEnumString(
  value: unknown,
  allowed: ReadonlySet<string>,
  path: string,
  rule: string,
  errors: ValidationIssue[],
): void {
  if (typeof value !== "string" || !allowed.has(value)) {
    addIssue(errors, path, `must be one of: ${Array.from(allowed).join(", ")}`, rule);
  }
}

function checkIntegerRange(
  value: unknown,
  min: number,
  max: number | null,
  path: string,
  errors: ValidationIssue[],
): void {
  if (
    typeof value !== "number" ||
    !Number.isInteger(value) ||
    value < min ||
    (max !== null && value > max)
  ) {
    addIssue(
      errors,
      path,
      `must be an integer >= ${min}${max !== null ? ` and <= ${max}` : ""}`,
      "integer",
    );
  }
}

function checkSafePrimitive(value: unknown, path: string, errors: ValidationIssue[]): void {
  if (value === null || typeof value === "boolean") {
    return;
  }
  if (typeof value === "number") {
    if (!Number.isFinite(value)) {
      addIssue(errors, path, "must be a finite number", "SafePrimitive");
    }
    return;
  }
  if (typeof value === "string") {
    if (value.length > 256) {
      addIssue(errors, path, "string length must be <= 256", "maxLength");
    }
    return;
  }
  addIssue(errors, path, "must be string, number, boolean, or null", "SafePrimitive");
}

function checkSafeMetadataKey(key: string, path: string, errors: ValidationIssue[]): boolean {
  if (!SAFE_METADATA_KEY_RE.test(key)) {
    addIssue(errors, path, `metadata key "${key}" fails SafeMetadataKey pattern`, "SafeMetadataKey");
    return false;
  }
  if (isForbiddenKey(key)) {
    addIssue(errors, path, `forbidden key "${key}" is prohibited by ForbiddenKeyPattern`, "ForbiddenKeyPattern");
    return false;
  }
  return true;
}

function checkFlatSafeMap(
  value: unknown,
  basePath: string,
  maxProperties: number,
  errors: ValidationIssue[],
): void {
  if (!isPlainObject(value)) {
    addIssue(errors, basePath, "must be an object", "type");
    return;
  }
  const entries = Object.entries(value);
  if (entries.length > maxProperties) {
    addIssue(errors, basePath, `must have at most ${maxProperties} properties`, "maxProperties");
  }
  for (const [k, v] of entries) {
    const childPath = `${basePath}.${k}`;
    checkSafeMetadataKey(k, childPath, errors);
    checkSafePrimitive(v, childPath, errors);
  }
}

export function validateTicketRef(input: unknown, basePath = "$.ticket_ref"): ValidationResult {
  const errors: ValidationIssue[] = [];
  if (!isPlainObject(input)) {
    addIssue(errors, basePath, "must be an object", "type");
    return { valid: false, errors };
  }

  checkAdditionalProperties(input, TICKET_ALLOWED_KEYS, basePath, errors);
  checkRequiredProperties(input, ["provider", "id"], basePath, errors);

  if ("provider" in input) {
    checkEnumString(input.provider, TICKET_PROVIDERS, `${basePath}.provider`, "TicketProvider", errors);
  }
  if ("id" in input) {
    checkPatternString(input.id, TICKET_ID_RE, `${basePath}.id`, "TicketId", errors);
  }
  if ("url" in input) {
    checkPatternString(input.url, HTTPS_CANONICAL_URL_RE, `${basePath}.url`, "TicketUrl", errors);
  }
  if ("status" in input) {
    checkEnumString(input.status, TICKET_STATUSES, `${basePath}.status`, "TicketStatus", errors);
  }
  if ("linked_at" in input) {
    if (typeof input.linked_at !== "string" || !isValidIsoUtcDate(input.linked_at)) {
      addIssue(errors, `${basePath}.linked_at`, "must be a valid ISO-8601 UTC date-time", "date-time");
    }
  }
  if ("meta" in input) {
    checkFlatSafeMap(input.meta, `${basePath}.meta`, 8, errors);
  }

  return { valid: errors.length === 0, errors };
}

export function validateReport(
  input: unknown,
  opts: ValidateReportOptions = {},
): ValidationResult {
  const errors: ValidationIssue[] = [];
  const candidate = opts.normalize_keys
    ? normalizeReportKeys(input, {
        transform_custom_keys: opts.transform_custom_keys ?? false,
      })
    : input;

  if (!isPlainObject(candidate)) {
    addIssue(errors, "$", "report payload must be a JSON object", "type");
    return { valid: false, errors };
  }

  checkAdditionalProperties(candidate, ROOT_ALLOWED_KEYS, "$", errors);
  checkRequiredProperties(candidate, ROOT_REQUIRED_KEYS, "$", errors);

  if ("schema_version" in candidate && candidate.schema_version !== "1.0") {
    addIssue(errors, "$.schema_version", 'schema_version must be "1.0"', "const");
  }
  if ("report_id" in candidate) {
    checkPatternString(candidate.report_id, UUID_V4_OR_V7_RE, "$.report_id", "UUIDv4/v7", errors);
  }
  if ("created_at" in candidate) {
    if (typeof candidate.created_at !== "string" || !isValidIsoUtcDate(candidate.created_at)) {
      addIssue(errors, "$.created_at", "must be a valid ISO-8601 UTC date-time", "date-time");
    }
  }
  if ("category" in candidate) {
    checkPatternString(candidate.category, SEMANTIC_KEY_RE, "$.category", "SemanticKey", errors);
  }
  if ("user_note" in candidate) {
    if (
      typeof candidate.user_note !== "string" ||
      candidate.user_note.length < 1 ||
      candidate.user_note.length > 500
    ) {
      addIssue(errors, "$.user_note", "must be a string with length 1..500", "user_note");
    }
  }

  // app
  if ("app" in candidate) {
    if (!isPlainObject(candidate.app)) {
      addIssue(errors, "$.app", "must be an object", "type");
    } else {
      checkAdditionalProperties(candidate.app, APP_ALLOWED_KEYS, "$.app", errors);
      checkRequiredProperties(candidate.app, ["name", "version"], "$.app", errors);
      if ("name" in candidate.app) {
        checkPatternString(candidate.app.name, SEMANTIC_KEY_RE, "$.app.name", "SemanticKey", errors);
      }
      if ("version" in candidate.app) {
        checkPatternString(candidate.app.version, SEMVER_RE, "$.app.version", "SemverString", errors);
      }
      if ("environment" in candidate.app) {
        checkEnumString(candidate.app.environment, APP_ENVS, "$.app.environment", "app.environment", errors);
      }
      if ("build_id" in candidate.app) {
        checkPatternString(candidate.app.build_id, BUILD_ID_RE, "$.app.build_id", "build_id", errors);
      }
      if ("platform" in candidate.app) {
        checkEnumString(candidate.app.platform, APP_PLATFORMS, "$.app.platform", "app.platform", errors);
      }
    }
  }

  // subject
  if ("subject" in candidate) {
    if (!isPlainObject(candidate.subject)) {
      addIssue(errors, "$.subject", "must be an object", "type");
    } else {
      checkAdditionalProperties(candidate.subject, SUBJECT_ALLOWED_KEYS, "$.subject", errors);
      if (Object.keys(candidate.subject).length < 1) {
        addIssue(errors, "$.subject", "must have at least 1 property", "minProperties");
      }
      for (const tokenKey of ["user_token", "tenant_token", "entity_token", "device_token"] as const) {
        if (tokenKey in candidate.subject) {
          checkPatternString(
            candidate.subject[tokenKey],
            PSEUDONYM_TOKEN_RE,
            `$.subject.${tokenKey}`,
            "PseudonymToken",
            errors,
          );
        }
      }
      if ("salt_epoch" in candidate.subject) {
        checkPatternString(
          candidate.subject.salt_epoch,
          SALT_EPOCH_RE,
          "$.subject.salt_epoch",
          "salt_epoch",
          errors,
        );
      }
    }
  }

  // state_flags
  if ("state_flags" in candidate) {
    if (!isPlainObject(candidate.state_flags)) {
      addIssue(errors, "$.state_flags", "must be an object", "type");
    } else {
      const entries = Object.entries(candidate.state_flags);
      if (entries.length > 24) {
        addIssue(errors, "$.state_flags", "must have at most 24 properties", "maxProperties");
      }
      for (const [k, v] of entries) {
        const path = `$.state_flags.${k}`;
        if (!SAFE_STATE_FLAG_KEY_RE.test(k)) {
          addIssue(errors, path, `key "${k}" fails SafeStateFlagKey pattern`, "SafeStateFlagKey");
        }
        if (isForbiddenKey(k)) {
          addIssue(errors, path, `forbidden key "${k}" is prohibited in state_flags`, "ForbiddenKeyPattern");
        }
        if (k === "offline" || k === "low_ram") {
          if (typeof v !== "boolean") {
            addIssue(errors, path, "must be a boolean", "type");
          }
        } else if (k === "profile") {
          checkEnumString(v, STATE_PROFILES, path, "StateProfile", errors);
        } else if (k === "app_version") {
          checkPatternString(v, SEMVER_RE, path, "SemverString", errors);
        } else if (typeof v === "boolean") {
          // valid
        } else if (typeof v === "string" && SAFE_STATE_FLAG_STRING_RE.test(v)) {
          // valid
        } else {
          addIssue(
            errors,
            path,
            "state flag value must be boolean or safe string matching ^[a-zA-Z0-9._-]{1,32}$",
            "StateFlags",
          );
        }
      }
    }
  }

  // breadcrumbs
  if ("breadcrumbs" in candidate) {
    if (!Array.isArray(candidate.breadcrumbs)) {
      addIssue(errors, "$.breadcrumbs", "must be an array", "type");
    } else {
      if (candidate.breadcrumbs.length > 200) {
        addIssue(errors, "$.breadcrumbs", "must contain at most 200 items", "maxItems");
      }
      for (let i = 0; i < candidate.breadcrumbs.length; i += 1) {
        const crumb = candidate.breadcrumbs[i];
        const path = `$.breadcrumbs[${i}]`;
        if (!isPlainObject(crumb)) {
          addIssue(errors, path, "must be an object", "type");
          continue;
        }
        checkAdditionalProperties(crumb, BREADCRUMB_ALLOWED_KEYS, path, errors);
        checkRequiredProperties(crumb, ["seq", "ts", "type", "action", "target_key"], path, errors);
        if ("seq" in crumb) {
          checkIntegerRange(crumb.seq, 1, null, `${path}.seq`, errors);
        }
        if ("ts" in crumb) {
          if (typeof crumb.ts !== "string" || !isValidIsoUtcDate(crumb.ts)) {
            addIssue(errors, `${path}.ts`, "must be a valid ISO-8601 UTC date-time", "date-time");
          }
        }
        if ("type" in crumb) {
          checkEnumString(crumb.type, BREADCRUMB_TYPES, `${path}.type`, "Breadcrumb.type", errors);
        }
        if ("action" in crumb) {
          checkPatternString(crumb.action, ACTION_RE, `${path}.action`, "Breadcrumb.action", errors);
        }
        if ("target_key" in crumb) {
          checkPatternString(crumb.target_key, SEMANTIC_KEY_RE, `${path}.target_key`, "SemanticKey", errors);
        }
        if ("target_source" in crumb) {
          checkEnumString(
            crumb.target_source,
            TARGET_SOURCES,
            `${path}.target_source`,
            "TargetSource",
            errors,
          );
        }
        if ("route" in crumb) {
          checkPatternString(crumb.route, PARAMETERIZED_ROUTE_RE, `${path}.route`, "ParameterizedRoute", errors);
        }
        if ("http_method" in crumb) {
          checkEnumString(crumb.http_method, HTTP_METHODS, `${path}.http_method`, "http_method", errors);
        }
        if ("http_status" in crumb) {
          checkIntegerRange(crumb.http_status, 0, 599, `${path}.http_status`, errors);
        }
        if ("duration_ms" in crumb) {
          checkIntegerRange(crumb.duration_ms, 0, 3_600_000, `${path}.duration_ms`, errors);
        }
        if ("meta" in crumb) {
          checkFlatSafeMap(crumb.meta, `${path}.meta`, 16, errors);
        }
      }
    }
  }

  // environment
  if ("environment" in candidate) {
    if (!isPlainObject(candidate.environment)) {
      addIssue(errors, "$.environment", "must be an object", "type");
    } else {
      checkAdditionalProperties(candidate.environment, ENV_ALLOWED_KEYS, "$.environment", errors);
      checkRequiredProperties(candidate.environment, ["runtime"], "$.environment", errors);
      if ("runtime" in candidate.environment) {
        checkEnumString(candidate.environment.runtime, ENV_RUNTIMES, "$.environment.runtime", "runtime", errors);
      }
      if ("os_family" in candidate.environment) {
        checkPatternString(candidate.environment.os_family, FAMILY_RE, "$.environment.os_family", "os_family", errors);
      }
      if ("browser_family" in candidate.environment) {
        checkPatternString(
          candidate.environment.browser_family,
          FAMILY_RE,
          "$.environment.browser_family",
          "browser_family",
          errors,
        );
      }
      if ("locale" in candidate.environment) {
        checkPatternString(candidate.environment.locale, LOCALE_RE, "$.environment.locale", "locale", errors);
      }
      if ("timezone" in candidate.environment) {
        checkPatternString(candidate.environment.timezone, TIMEZONE_RE, "$.environment.timezone", "timezone", errors);
      }
      if ("viewport" in candidate.environment) {
        const vp = candidate.environment.viewport;
        if (!isPlainObject(vp)) {
          addIssue(errors, "$.environment.viewport", "must be an object", "type");
        } else {
          checkAdditionalProperties(vp, VIEWPORT_ALLOWED_KEYS, "$.environment.viewport", errors);
          checkRequiredProperties(vp, ["width", "height"], "$.environment.viewport", errors);
          if ("width" in vp) {
            checkIntegerRange(vp.width, 0, 16384, "$.environment.viewport.width", errors);
          }
          if ("height" in vp) {
            checkIntegerRange(vp.height, 0, 16384, "$.environment.viewport.height", errors);
          }
        }
      }
      if ("online" in candidate.environment && typeof candidate.environment.online !== "boolean") {
        addIssue(errors, "$.environment.online", "must be a boolean", "type");
      }
      if ("route" in candidate.environment) {
        checkPatternString(
          candidate.environment.route,
          PARAMETERIZED_ROUTE_RE,
          "$.environment.route",
          "ParameterizedRoute",
          errors,
        );
      }
    }
  }

  // error
  if ("error" in candidate) {
    if (!isPlainObject(candidate.error)) {
      addIssue(errors, "$.error", "must be an object", "type");
    } else {
      checkAdditionalProperties(candidate.error, ERROR_ALLOWED_KEYS, "$.error", errors);
      checkRequiredProperties(candidate.error, ["name", "message"], "$.error", errors);
      if (
        "name" in candidate.error &&
        (typeof candidate.error.name !== "string" ||
          candidate.error.name.length < 1 ||
          candidate.error.name.length > 128)
      ) {
        addIssue(errors, "$.error.name", "must be a string with length 1..128", "error.name");
      }
      if (
        "message" in candidate.error &&
        (typeof candidate.error.message !== "string" || candidate.error.message.length > 512)
      ) {
        addIssue(errors, "$.error.message", "must be a string with length <= 512", "error.message");
      }
      if ("code" in candidate.error) {
        checkPatternString(candidate.error.code, ERROR_CODE_RE, "$.error.code", "error.code", errors);
      }
      if ("stack_frames" in candidate.error) {
        if (!Array.isArray(candidate.error.stack_frames)) {
          addIssue(errors, "$.error.stack_frames", "must be an array", "type");
        } else {
          if (candidate.error.stack_frames.length > 30) {
            addIssue(errors, "$.error.stack_frames", "must contain at most 30 items", "maxItems");
          }
          for (let i = 0; i < candidate.error.stack_frames.length; i += 1) {
            const frame = candidate.error.stack_frames[i];
            const path = `$.error.stack_frames[${i}]`;
            if (!isPlainObject(frame)) {
              addIssue(errors, path, "must be an object", "type");
              continue;
            }
            checkAdditionalProperties(frame, FRAME_ALLOWED_KEYS, path, errors);
            checkRequiredProperties(frame, ["file"], path, errors);
            if ("fn" in frame && (typeof frame.fn !== "string" || frame.fn.length > 128)) {
              addIssue(errors, `${path}.fn`, "must be a string with length <= 128", "maxLength");
            }
            if ("file" in frame && (typeof frame.file !== "string" || frame.file.length > 256)) {
              addIssue(errors, `${path}.file`, "must be a string with length <= 256", "maxLength");
            }
            if ("line" in frame) {
              checkIntegerRange(frame.line, 0, null, `${path}.line`, errors);
            }
            if ("column" in frame) {
              checkIntegerRange(frame.column, 0, null, `${path}.column`, errors);
            }
            if ("in_app" in frame && typeof frame.in_app !== "boolean") {
              addIssue(errors, `${path}.in_app`, "must be a boolean", "type");
            }
          }
        }
      }
    }
  }

  // error_fingerprint
  if ("error_fingerprint" in candidate) {
    checkPatternString(
      candidate.error_fingerprint,
      ERROR_FINGERPRINT_RE,
      "$.error_fingerprint",
      "error_fingerprint",
      errors,
    );
  }

  // ticket_ref
  if ("ticket_ref" in candidate) {
    const ticketResult = validateTicketRef(candidate.ticket_ref, "$.ticket_ref");
    errors.push(...ticketResult.errors);
  }

  // metadata (max depth 2)
  if ("metadata" in candidate) {
    if (!isPlainObject(candidate.metadata)) {
      addIssue(errors, "$.metadata", "must be an object", "type");
    } else {
      const entries = Object.entries(candidate.metadata);
      if (entries.length > 32) {
        addIssue(errors, "$.metadata", "must have at most 32 properties", "maxProperties");
      }
      for (const [k, v] of entries) {
        const path = `$.metadata.${k}`;
        checkSafeMetadataKey(k, path, errors);
        if (isPlainObject(v)) {
          checkFlatSafeMap(v, path, 16, errors);
        } else {
          checkSafePrimitive(v, path, errors);
        }
      }
    }
  }

  // attachments
  if ("attachments" in candidate) {
    if (!Array.isArray(candidate.attachments)) {
      addIssue(errors, "$.attachments", "must be an array", "type");
    } else {
      if (candidate.attachments.length > 10) {
        addIssue(errors, "$.attachments", "must contain at most 10 items", "maxItems");
      }
      for (let i = 0; i < candidate.attachments.length; i += 1) {
        const att = candidate.attachments[i];
        const path = `$.attachments[${i}]`;
        if (!isPlainObject(att)) {
          addIssue(errors, path, "must be an object", "type");
          continue;
        }
        checkAdditionalProperties(att, ATTACHMENT_ALLOWED_KEYS, path, errors);
        checkRequiredProperties(
          att,
          ["id", "kind", "mime_type", "size_bytes", "sha256", "storage_uri", "redacted"],
          path,
          errors,
        );
        if ("id" in att) {
          checkPatternString(att.id, ATTACHMENT_ID_RE, `${path}.id`, "AttachmentRef.id", errors);
        }
        if ("kind" in att) {
          checkEnumString(att.kind, ATTACHMENT_KINDS, `${path}.kind`, "AttachmentRef.kind", errors);
        }
        if ("mime_type" in att) {
          checkPatternString(att.mime_type, MIME_TYPE_RE, `${path}.mime_type`, "mime_type", errors);
        }
        if ("size_bytes" in att) {
          checkIntegerRange(att.size_bytes, 1, 104_857_600, `${path}.size_bytes`, errors);
        }
        if ("sha256" in att) {
          checkPatternString(att.sha256, SHA256_HEX_RE, `${path}.sha256`, "sha256", errors);
        }
        if ("storage_uri" in att) {
          checkPatternString(att.storage_uri, STORAGE_URI_RE, `${path}.storage_uri`, "storage_uri", errors);
        }
        if ("redacted" in att && att.redacted !== true) {
          addIssue(errors, `${path}.redacted`, "redacted must be true", "const");
        }
      }
    }
  }

  // privacy
  let privacyMode: unknown;
  if ("privacy" in candidate) {
    if (!isPlainObject(candidate.privacy)) {
      addIssue(errors, "$.privacy", "must be an object", "type");
    } else {
      privacyMode = candidate.privacy.mode;
      checkAdditionalProperties(candidate.privacy, PRIVACY_ALLOWED_KEYS, "$.privacy", errors);
      checkRequiredProperties(
        candidate.privacy,
        ["mode", "scrubber_version", "redaction_count"],
        "$.privacy",
        errors,
      );
      if ("mode" in candidate.privacy) {
        checkEnumString(candidate.privacy.mode, PRIVACY_MODES, "$.privacy.mode", "PrivacyMode", errors);
      }
      if ("scrubber_version" in candidate.privacy) {
        checkPatternString(
          candidate.privacy.scrubber_version,
          SEMVER_RE,
          "$.privacy.scrubber_version",
          "SemverString",
          errors,
        );
      }
      if ("redaction_count" in candidate.privacy) {
        checkIntegerRange(
          candidate.privacy.redaction_count,
          0,
          100_000,
          "$.privacy.redaction_count",
          errors,
        );
      }
      if ("redacted_rules" in candidate.privacy) {
        const rules = candidate.privacy.redacted_rules;
        if (!Array.isArray(rules)) {
          addIssue(errors, "$.privacy.redacted_rules", "must be an array", "type");
        } else {
          if (rules.length > 32) {
            addIssue(errors, "$.privacy.redacted_rules", "must contain at most 32 items", "maxItems");
          }
          const seen = new Set<string>();
          for (let i = 0; i < rules.length; i += 1) {
            const rule = rules[i];
            checkPatternString(rule, REDACTED_RULE_RE, `$.privacy.redacted_rules[${i}]`, "redacted_rule", errors);
            if (typeof rule === "string") {
              if (seen.has(rule)) {
                addIssue(errors, `$.privacy.redacted_rules[${i}]`, `duplicate rule "${rule}"`, "uniqueItems");
              }
              seen.add(rule);
            }
          }
        }
      }
      if ("key_policy" in candidate.privacy) {
        checkEnumString(candidate.privacy.key_policy, KEY_POLICIES, "$.privacy.key_policy", "KeyPolicy", errors);
      }
      if (
        "pseudonymized" in candidate.privacy &&
        typeof candidate.privacy.pseudonymized !== "boolean"
      ) {
        addIssue(errors, "$.privacy.pseudonymized", "must be a boolean", "type");
      }
    }
  }

  // allOf conditional 1: user_note prohibited in key-only mode
  if (privacyMode === "key-only" && "user_note" in candidate && candidate.user_note !== undefined) {
    addIssue(
      errors,
      "$.user_note",
      'user_note is forbidden when privacy.mode is "key-only"',
      "allOf.keyOnlyNoUserNote",
    );
  }

  // allOf conditional 2: error requires error_fingerprint
  if (
    "error" in candidate &&
    candidate.error !== undefined &&
    (!("error_fingerprint" in candidate) || candidate.error_fingerprint === undefined)
  ) {
    addIssue(
      errors,
      "$.error_fingerprint",
      "error_fingerprint is required when error is present",
      "allOf.errorRequiresFingerprint",
    );
  }

  return { valid: errors.length === 0, errors };
}

export function assertValidReport(
  input: unknown,
  opts: ValidateReportOptions = {},
): asserts input is ReportV1 {
  const result = validateReport(input, opts);
  if (!result.valid) {
    const details = result.errors.map((e) => `${e.path}: ${e.message}`).join("; ");
    throw new Error(`Invalid ReportV1 payload: ${details}`);
  }
}
