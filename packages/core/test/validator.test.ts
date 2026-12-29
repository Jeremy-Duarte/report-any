import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { serializeReport } from "../src/serialization.js";
import { FORBIDDEN_KEY_RE, isForbiddenKey } from "../src/privacy/invariants.js";
import type { ReportV1 } from "../src/types.js";
import { assertValidReport, validateReport } from "../src/validator.js";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../../..");
const EXAMPLES_DIR = join(REPO_ROOT, "schema", "examples");

function loadExample(name: string): unknown {
  return JSON.parse(readFileSync(join(EXAMPLES_DIR, name), "utf8"));
}

describe("validator (ReportV1 parity with schema/report.v1.json)", () => {
  it("accepts valid-minimal and valid-full examples", () => {
    assert.equal(validateReport(loadExample("valid-minimal.v1.json")).valid, true);
    const full = loadExample("valid-full.v1.json");
    assert.equal(validateReport(full).valid, true);
    assert.doesNotThrow(() => assertValidReport(full));
  });

  it("rejects invalid-pii-leak and invalid-unallowed-flag examples", () => {
    const leakResult = validateReport(loadExample("invalid-pii-leak.v1.json"));
    assert.equal(leakResult.valid, false);
    assert.equal(
      leakResult.errors.some((e) => e.rule === "allOf.keyOnlyNoUserNote"),
      true,
    );
    assert.equal(
      leakResult.errors.some((e) => e.rule === "ForbiddenKeyPattern"),
      true,
    );

    const flagResult = validateReport(loadExample("invalid-unallowed-flag.v1.json"));
    assert.equal(flagResult.valid, false);
    assert.equal(
      flagResult.errors.some((e) => e.path.startsWith("$.state_flags.")),
      true,
    );
  });

  it("enforces user_note prohibition in key-only and allows it in key-only-sanitized-note", () => {
    const minimal = loadExample("valid-minimal.v1.json") as ReportV1;
    const withNoteKeyOnly = { ...minimal, user_note: "nota breve" };
    assert.equal(validateReport(withNoteKeyOnly).valid, false);

    const withNoteOptIn = {
      ...minimal,
      user_note: "nota breve sanitizada",
      privacy: { ...minimal.privacy, mode: "key-only-sanitized-note" as const },
    };
    assert.equal(validateReport(withNoteOptIn).valid, true);
  });

  it("requires error_fingerprint whenever error is present", () => {
    const minimal = loadExample("valid-minimal.v1.json") as ReportV1;
    const missingFp = {
      ...minimal,
      error: { name: "Error", message: "boom" },
    };
    const res = validateReport(missingFp);
    assert.equal(res.valid, false);
    assert.equal(
      res.errors.some((e) => e.rule === "allOf.errorRequiresFingerprint"),
      true,
    );
  });

  it("blocks forbidden keys in camelCase, kebab-case, snake_case, and enforces metadata depth <= 2", () => {
    const minimal = loadExample("valid-minimal.v1.json") as ReportV1;
    for (const forbidden of ["innerText", "inner-text", "access_token", "cardNumber", "LOCAL_SALT", "price"]) {
      const bad = { ...minimal, metadata: { [forbidden]: "x" } };
      const res = validateReport(bad);
      assert.equal(res.valid, false, `expected forbidden key "${forbidden}" to fail`);
    }

    const tooDeep = {
      ...minimal,
      metadata: { level1: { level2: { level3: true } } },
    };
    assert.equal(validateReport(tooDeep).valid, false);
  });

  it("normalizes camelCase input when normalize_keys is true and rejects impossible calendar dates", () => {
    const full = loadExample("valid-full.v1.json") as ReportV1;
    const camel = serializeReport(full, { naming_convention: "camelCase" });

    assert.equal(validateReport(camel).valid, false);
    assert.equal(validateReport(camel, { normalize_keys: true }).valid, true);

    const badDate = { ...full, created_at: "2026-02-30T10:00:00Z" };
    assert.equal(validateReport(badDate).valid, false);
  });

  it("maintains parity between isForbiddenKey, FORBIDDEN_KEY_RE, and schema ForbiddenKeyPattern (F-07)", () => {
    const schema = JSON.parse(
      readFileSync(join(REPO_ROOT, "schema", "report.v1.json"), "utf8"),
    ) as { $defs: { ForbiddenKeyPattern: { pattern: string } } };
    const schemaRe = new RegExp(schema.$defs.ForbiddenKeyPattern.pattern, "u");

    assert.equal(FORBIDDEN_KEY_RE.source, schemaRe.source);

    const forbiddenKeys = [
      "customer_balance",
      "user_email",
      "payment_amount",
      "auth_token",
      "card_number",
      "customerUserId",
      "JWTHeader",
      "myJWTHeader",
      "userID",
      "billing-address",
      "app_salt",
      "local_salt",
      "creditCard",
      "innerText",
      "inner-text",
      "password",
    ];
    for (const key of forbiddenKeys) {
      assert.equal(isForbiddenKey(key), true, `isForbiddenKey missed "${key}"`);
      assert.equal(FORBIDDEN_KEY_RE.test(key), true, `FORBIDDEN_KEY_RE missed "${key}"`);
      assert.equal(schemaRe.test(key), true, `schema ForbiddenKeyPattern missed "${key}"`);
    }

    const safeKeys = [
      "offline",
      "profile",
      "low_ram",
      "app_version",
      "pos_mode",
      "todo_filter",
      "printer_ready",
      "panel",
      "PANEL",
      "discard",
      "DISCARD",
      "spinner",
      "SPINNER",
      "syntax",
      "telemetry",
    ];
    for (const key of safeKeys) {
      assert.equal(isForbiddenKey(key), false, `isForbiddenKey false positive "${key}"`);
      assert.equal(FORBIDDEN_KEY_RE.test(key), false, `FORBIDDEN_KEY_RE false positive "${key}"`);
      assert.equal(schemaRe.test(key), false, `schema ForbiddenKeyPattern false positive "${key}"`);
    }
  });
});
