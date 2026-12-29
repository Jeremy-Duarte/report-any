import type { NamingConvention, ReportV1, SerializationOptions } from "./types.js";

type KeyMap = Readonly<Record<string, string>>;

function invertMap(map: KeyMap): KeyMap {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(map)) {
    out[v] = k;
  }
  return out;
}

const ROOT_SNAKE_TO_CAMEL: KeyMap = {
  schema_version: "schemaVersion",
  report_id: "reportId",
  created_at: "createdAt",
  user_note: "userNote",
  state_flags: "stateFlags",
  error_fingerprint: "errorFingerprint",
  ticket_ref: "ticketRef",
};

const APP_SNAKE_TO_CAMEL: KeyMap = {
  build_id: "buildId",
};

const SUBJECT_SNAKE_TO_CAMEL: KeyMap = {
  user_token: "userToken",
  tenant_token: "tenantToken",
  entity_token: "entityToken",
  device_token: "deviceToken",
  salt_epoch: "saltEpoch",
};

const STATE_FLAGS_SNAKE_TO_CAMEL: KeyMap = {
  low_ram: "lowRam",
  app_version: "appVersion",
};

const BREADCRUMB_SNAKE_TO_CAMEL: KeyMap = {
  target_key: "targetKey",
  target_source: "targetSource",
  http_method: "httpMethod",
  http_status: "httpStatus",
  duration_ms: "durationMs",
};

const ENVIRONMENT_SNAKE_TO_CAMEL: KeyMap = {
  os_family: "osFamily",
  browser_family: "browserFamily",
};

const ERROR_SNAKE_TO_CAMEL: KeyMap = {
  stack_frames: "stackFrames",
};

const STACK_FRAME_SNAKE_TO_CAMEL: KeyMap = {
  in_app: "inApp",
};

const TICKET_REF_SNAKE_TO_CAMEL: KeyMap = {
  linked_at: "linkedAt",
};

const ATTACHMENT_SNAKE_TO_CAMEL: KeyMap = {
  mime_type: "mimeType",
  size_bytes: "sizeBytes",
  storage_uri: "storageUri",
};

const PRIVACY_SNAKE_TO_CAMEL: KeyMap = {
  scrubber_version: "scrubberVersion",
  redaction_count: "redactionCount",
  redacted_rules: "redactedRules",
  key_policy: "keyPolicy",
};

const ROOT_CAMEL_TO_SNAKE = invertMap(ROOT_SNAKE_TO_CAMEL);
const APP_CAMEL_TO_SNAKE = invertMap(APP_SNAKE_TO_CAMEL);
const SUBJECT_CAMEL_TO_SNAKE = invertMap(SUBJECT_SNAKE_TO_CAMEL);
const STATE_FLAGS_CAMEL_TO_SNAKE = invertMap(STATE_FLAGS_SNAKE_TO_CAMEL);
const BREADCRUMB_CAMEL_TO_SNAKE = invertMap(BREADCRUMB_SNAKE_TO_CAMEL);
const ENVIRONMENT_CAMEL_TO_SNAKE = invertMap(ENVIRONMENT_SNAKE_TO_CAMEL);
const ERROR_CAMEL_TO_SNAKE = invertMap(ERROR_SNAKE_TO_CAMEL);
const STACK_FRAME_CAMEL_TO_SNAKE = invertMap(STACK_FRAME_SNAKE_TO_CAMEL);
const TICKET_REF_CAMEL_TO_SNAKE = invertMap(TICKET_REF_SNAKE_TO_CAMEL);
const ATTACHMENT_CAMEL_TO_SNAKE = invertMap(ATTACHMENT_SNAKE_TO_CAMEL);
const PRIVACY_CAMEL_TO_SNAKE = invertMap(PRIVACY_SNAKE_TO_CAMEL);

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function snakeToCamel(key: string): string {
  return key.replace(/_([a-z0-9])/g, (_, ch: string) => ch.toUpperCase());
}

function camelToSnake(key: string): string {
  return key
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1_$2")
    .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
    .toLowerCase();
}

function cloneCustomValue(
  value: unknown,
  direction: "toCamel" | "toSnake",
  transformCustomKeys: boolean,
  seen: WeakSet<object>,
): unknown {
  if (value === null || typeof value !== "object") {
    return value;
  }

  if (seen.has(value)) {
    return value;
  }
  seen.add(value);

  try {
    if (Array.isArray(value)) {
      return value.map((entry) =>
        cloneCustomValue(entry, direction, transformCustomKeys, seen),
      );
    }

    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      const targetKey = transformCustomKeys
        ? direction === "toCamel"
          ? snakeToCamel(k)
          : camelToSnake(k)
        : k;
      out[targetKey] = cloneCustomValue(v, direction, transformCustomKeys, seen);
    }
    return out;
  } finally {
    seen.delete(value);
  }
}

function mapObjectKeys(
  input: Record<string, unknown>,
  direction: "toCamel" | "toSnake",
  table: KeyMap,
  customTransform: ((key: string) => string) | null,
  nestedMapper?: (canonicalKey: string, value: unknown) => unknown,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};

  for (const [key, val] of Object.entries(input)) {
    const mappedKey = table[key] ?? (customTransform ? customTransform(key) : key);
    const canonicalKey = direction === "toSnake" ? mappedKey : key;
    out[mappedKey] = nestedMapper ? nestedMapper(canonicalKey, val) : val;
  }

  return out;
}

function transformReportObject(
  raw: Record<string, unknown>,
  direction: "toCamel" | "toSnake",
  transformCustomKeys: boolean,
): Record<string, unknown> {
  const rootTable = direction === "toCamel" ? ROOT_SNAKE_TO_CAMEL : ROOT_CAMEL_TO_SNAKE;
  const appTable = direction === "toCamel" ? APP_SNAKE_TO_CAMEL : APP_CAMEL_TO_SNAKE;
  const subjectTable = direction === "toCamel" ? SUBJECT_SNAKE_TO_CAMEL : SUBJECT_CAMEL_TO_SNAKE;
  const stateFlagsTable =
    direction === "toCamel" ? STATE_FLAGS_SNAKE_TO_CAMEL : STATE_FLAGS_CAMEL_TO_SNAKE;
  const breadcrumbTable =
    direction === "toCamel" ? BREADCRUMB_SNAKE_TO_CAMEL : BREADCRUMB_CAMEL_TO_SNAKE;
  const envTable =
    direction === "toCamel" ? ENVIRONMENT_SNAKE_TO_CAMEL : ENVIRONMENT_CAMEL_TO_SNAKE;
  const errorTable = direction === "toCamel" ? ERROR_SNAKE_TO_CAMEL : ERROR_CAMEL_TO_SNAKE;
  const frameTable =
    direction === "toCamel" ? STACK_FRAME_SNAKE_TO_CAMEL : STACK_FRAME_CAMEL_TO_SNAKE;
  const ticketTable =
    direction === "toCamel" ? TICKET_REF_SNAKE_TO_CAMEL : TICKET_REF_CAMEL_TO_SNAKE;
  const attachmentTable =
    direction === "toCamel" ? ATTACHMENT_SNAKE_TO_CAMEL : ATTACHMENT_CAMEL_TO_SNAKE;
  const privacyTable = direction === "toCamel" ? PRIVACY_SNAKE_TO_CAMEL : PRIVACY_CAMEL_TO_SNAKE;

  const customFn = transformCustomKeys
    ? direction === "toCamel"
      ? snakeToCamel
      : camelToSnake
    : null;

  const seen = new WeakSet<object>();

  const mapChild = (canonicalKey: string, value: unknown): unknown => {
    if (canonicalKey === "app" && isPlainObject(value)) {
      return mapObjectKeys(value, direction, appTable, null);
    }

    if (canonicalKey === "subject" && isPlainObject(value)) {
      return mapObjectKeys(value, direction, subjectTable, null);
    }

    if (canonicalKey === "state_flags" && isPlainObject(value)) {
      return mapObjectKeys(value, direction, stateFlagsTable, customFn);
    }

    if (canonicalKey === "breadcrumbs" && Array.isArray(value)) {
      return value.map((item) => {
        if (!isPlainObject(item)) {
          return cloneCustomValue(item, direction, transformCustomKeys, seen);
        }
        return mapObjectKeys(item, direction, breadcrumbTable, null, (childKey, childVal) => {
          if (childKey === "meta" && isPlainObject(childVal)) {
            return cloneCustomValue(childVal, direction, transformCustomKeys, seen);
          }
          return childVal;
        });
      });
    }

    if (canonicalKey === "environment" && isPlainObject(value)) {
      return mapObjectKeys(value, direction, envTable, null, (childKey, childVal) => {
        if (childKey === "viewport" && isPlainObject(childVal)) {
          return { ...childVal };
        }
        return childVal;
      });
    }

    if (canonicalKey === "error" && isPlainObject(value)) {
      return mapObjectKeys(value, direction, errorTable, null, (childKey, childVal) => {
        if (childKey === "stack_frames" && Array.isArray(childVal)) {
          return childVal.map((frame) =>
            isPlainObject(frame) ? mapObjectKeys(frame, direction, frameTable, null) : frame,
          );
        }
        return childVal;
      });
    }

    if (canonicalKey === "ticket_ref" && isPlainObject(value)) {
      return mapObjectKeys(value, direction, ticketTable, null, (childKey, childVal) => {
        if (childKey === "meta" && isPlainObject(childVal)) {
          return cloneCustomValue(childVal, direction, transformCustomKeys, seen);
        }
        return childVal;
      });
    }

    if (canonicalKey === "metadata" && isPlainObject(value)) {
      return cloneCustomValue(value, direction, transformCustomKeys, seen);
    }

    if (canonicalKey === "attachments" && Array.isArray(value)) {
      return value.map((att) =>
        isPlainObject(att) ? mapObjectKeys(att, direction, attachmentTable, null) : att,
      );
    }

    if (canonicalKey === "privacy" && isPlainObject(value)) {
      return mapObjectKeys(value, direction, privacyTable, null, (childKey, childVal) => {
        if (childKey === "redacted_rules" && Array.isArray(childVal)) {
          return [...childVal];
        }
        return childVal;
      });
    }

    return cloneCustomValue(value, direction, false, seen);
  };

  return mapObjectKeys(raw, direction, rootTable, null, mapChild);
}

export function serializeReport(
  report: ReportV1,
  opts: SerializationOptions = {},
): Record<string, unknown> {
  const naming: NamingConvention = opts.naming_convention ?? "snake_case";
  const transformCustomKeys = opts.transform_custom_keys ?? false;

  if (naming === "snake_case") {
    const cloned = cloneCustomValue(
      report as unknown as Record<string, unknown>,
      "toSnake",
      false,
      new WeakSet<object>(),
    );
    return cloned as Record<string, unknown>;
  }

  return transformReportObject(
    report as unknown as Record<string, unknown>,
    "toCamel",
    transformCustomKeys,
  );
}

export function normalizeReportKeys(
  rawPayload: unknown,
  opts: { transform_custom_keys?: boolean } = {},
): unknown {
  if (!isPlainObject(rawPayload)) {
    return rawPayload;
  }

  return transformReportObject(rawPayload, "toSnake", opts.transform_custom_keys ?? false);
}
