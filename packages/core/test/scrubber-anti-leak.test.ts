import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  DefaultScrubberPlugin,
  isValidLuhn,
  scrubReport,
} from "../src/privacy/default-scrubber.js";
import { ScrubberFailureError } from "../src/privacy/invariants.js";
import type { ScrubberPlugin } from "../src/types.js";

const SAMPLE_JWT =
  "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U";
const VALID_LUHN_PAN = "4532 0151 1283 0366";
const INVALID_LUHN_DIGITS = "4532 0151 1283 0367";
const SAMPLE_SALT_HEX = "a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f90";

describe("DefaultScrubberPlugin (10 rules + fail-closed)", () => {
  it("redacts jwt, bearer, email, secret_kv, query_param, phone, currency_amount, os_user_path, and local_salt_leak", () => {
    const scrubber = new DefaultScrubberPlugin({
      local_secrets: () => [SAMPLE_SALT_HEX],
    });

    const payload = {
      msg1: `Token ${SAMPLE_JWT}`,
      msg2: "Header Bearer abcdef1234567890",
      msg3: "Contact alice.doe@example.com for details",
      msg4: "password=supersecret api_key:sk_live_abc123",
      msg5: "Failed at /orders?token=secret123&user=bob",
      msg6: "Call +51 987 654 321 or (415) 555-2671",
      msg7: "Charged $199.99 and S/ 450.00 and 120 USD",
      msg8: "at /home/alice/project/src/app.ts and /Users/bob/app.ts and C:\\Users\\carol\\pos\\index.ts",
      msg9: `leaked ${SAMPLE_SALT_HEX} in log`,
    };

    const result = scrubber.scrub(payload);
    const serialized = JSON.stringify(result.value);

    assert.equal(serialized.includes(SAMPLE_JWT), false);
    assert.equal(serialized.includes("abcdef1234567890"), false);
    assert.equal(serialized.includes("alice.doe@example.com"), false);
    assert.equal(serialized.includes("supersecret"), false);
    assert.equal(serialized.includes("sk_live_abc123"), false);
    assert.equal(serialized.includes("token=secret123"), false);
    assert.equal(serialized.includes("987 654 321"), false);
    assert.equal(serialized.includes("555-2671"), false);
    assert.equal(serialized.includes("199.99"), false);
    assert.equal(serialized.includes("450.00"), false);
    assert.equal(serialized.includes("120 USD"), false);
    assert.equal(serialized.includes("/home/alice/"), false);
    assert.equal(serialized.includes("/Users/bob/"), false);
    assert.equal(serialized.includes("C:\\\\Users\\\\carol\\\\"), false);
    assert.equal(serialized.includes(SAMPLE_SALT_HEX), false);

    for (const expectedRule of [
      "jwt",
      "bearer",
      "email",
      "secret_kv",
      "query_param",
      "phone",
      "currency_amount",
      "os_user_path",
      "local_salt_leak",
    ]) {
      assert.equal(
        result.redacted_rules.includes(expectedRule),
        true,
        `missing expected rule: ${expectedRule}`,
      );
    }
  });

  it("validates PAN with Luhn by default and redacts non-Luhn only in strict mode", () => {
    assert.equal(isValidLuhn(VALID_LUHN_PAN), true);
    assert.equal(isValidLuhn(INVALID_LUHN_DIGITS), false);

    const standard = new DefaultScrubberPlugin();
    const standardResult = standard.scrub({
      real: `card ${VALID_LUHN_PAN}`,
      nonLuhn: `ref ${INVALID_LUHN_DIGITS}`,
    });
    assert.equal(standardResult.value.real, "card [REDACTED:pan]");
    assert.equal(standardResult.value.nonLuhn, `ref ${INVALID_LUHN_DIGITS}`);
    assert.equal(standardResult.redacted_rules.includes("pan"), true);

    const strict = new DefaultScrubberPlugin({ strict_pan_without_luhn: true });
    const strictResult = strict.scrub({
      nonLuhn: `ref ${INVALID_LUHN_DIGITS}`,
    });
    assert.equal(strictResult.value.nonLuhn, "ref [REDACTED:pan]");
  });

  it("preserves semver, ISO dates/timestamps, UUIDs, hashes, and pseudonym tokens", () => {
    const scrubber = new DefaultScrubberPlugin();
    const safe = {
      version: "26.15.1",
      bigVersion: "10.28.100",
      date: "2026-12-28",
      ts: "2026-12-28T21:19:35.123Z",
      uuid: "01950f4c-2a6e-7c3d-9b1f-3a4b5c6d7e8f",
      hash: "9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08",
      user_token: "usr_9a3f1c0e4b21",
    };

    const result = scrubber.scrub(safe);
    assert.equal(result.redaction_count, 0);
    assert.deepEqual(result.value, safe);
  });

  it("drops forbidden keys across snake_case, camelCase, kebab-case, and uppercase", () => {
    const scrubber = new DefaultScrubberPlugin();
    const input = {
      safe_key: "ok",
      inner_text: "secret",
      innerText: "secret",
      "inner-text": "secret",
      ACCESS_TOKEN: "tok",
      amount: 50,
      cardNumber: "4532015112830366",
      local_salt: SAMPLE_SALT_HEX,
      nested: {
        price: 10,
        okFlag: true,
      },
    };

    const result = scrubber.scrub(input);
    assert.deepEqual(result.value, {
      safe_key: "ok",
      nested: { okFlag: true },
    });
    assert.equal(result.redacted_rules.includes("secret_kv"), true);
    assert.equal(result.redacted_rules.includes("currency_amount"), true);
    assert.equal(result.redacted_rules.includes("local_salt_leak"), true);
    assert.equal(result.redaction_count, 8);
  });

  it("handles circular references and maxDepth safely without throwing", () => {
    const scrubber = new DefaultScrubberPlugin({ max_depth: 3 });
    const cyclic: Record<string, unknown> = { a: { b: { c: { d: "too deep" } } } };
    cyclic.self = cyclic;

    const result = scrubber.scrub(cyclic);
    const out = result.value as Record<string, unknown>;
    assert.equal(out.self, "[REDACTED:circular]");
    assert.deepEqual(out.a, { b: { c: "[REDACTED:max_depth]" } });
    assert.equal(result.redacted_rules.includes("circular_ref"), true);
    assert.equal(result.redacted_rules.includes("max_depth"), true);
  });

  it("fails closed with ScrubberFailureError when a scrubber throws or returns invalid output", () => {
    const throwingScrubber: ScrubberPlugin = {
      name: "broken-scrubber",
      version: "1.0.0",
      scrub() {
        throw new Error("boom");
      },
    };

    assert.throws(
      () => scrubReport({ ok: true }, [new DefaultScrubberPlugin(), throwingScrubber]),
      (err: unknown) =>
        err instanceof ScrubberFailureError && err.scrubber_name === "broken-scrubber",
    );

    assert.throws(
      () => scrubReport({ ok: true }, []),
      ScrubberFailureError,
    );
  });

  it("redacts raw_subject_ids, defensive subject_id_kv, and composite forbidden keys while keeping pseudonym tokens (F-06/F-07)", () => {
    const scrubber = new DefaultScrubberPlugin({
      raw_subject_ids: () => ["raw-backend-user-42", "tenant-acme-9", "u7"],
    });

    const payload = {
      subject: {
        user_token: "usr_9a3f1c0e4b21",
        tenant_token: "tnt_44b2c910a8e1",
        salt_epoch: "2026-Q4",
      },
      message:
        "userId=raw-backend-user-42 tenant=tenant-acme-9 short=u7 keep=u70 user_id=alice-999 customer_id=cust-77 account_id:acc-88 safe_token=usr_9a3f1c0e4b21",
      metadata: {
        safe_mode: "pos",
        customer_balance: 100,
        payment_amount: 50,
        auth_token: "tok-123",
        card_number: "4532015112830366",
        user_email: "bob@example.com",
        customerUserId: "raw-id",
        user_token: "raw-secret-not-a-pseudonym",
      },
      standalone_ref: "usr_9a3f1c0e4b21",
      standalone_token: "usr_9a3f1c0e4b21",
    };

    const result = scrubber.scrub(payload);
    const out = result.value as Record<string, unknown>;

    // Valid subject tokens preserved
    assert.deepEqual(out.subject, payload.subject);
    assert.equal(out.standalone_ref, "usr_9a3f1c0e4b21");
    assert.equal("standalone_token" in out, false);

    // Raw IDs and KV IDs redacted; short ID respects token boundary (u70 preserved)
    const msg = String(out.message);
    assert.equal(msg.includes("raw-backend-user-42"), false);
    assert.equal(msg.includes("tenant-acme-9"), false);
    assert.equal(msg.includes("short=[REDACTED:subject_id]"), true);
    assert.equal(msg.includes("keep=u70"), true);
    assert.equal(msg.includes("alice-999"), false);
    assert.equal(msg.includes("cust-77"), false);
    assert.equal(msg.includes("acc-88"), false);
    assert.equal(msg.includes("safe_token=usr_9a3f1c0e4b21"), true);
    assert.equal(result.redacted_rules.includes("subject_id"), true);
    assert.equal(result.redacted_rules.includes("subject_id_kv"), true);

    // Composite forbidden keys dropped
    assert.deepEqual(out.metadata, { safe_mode: "pos" });
    assert.equal(result.redacted_rules.includes("currency_amount"), true);
    assert.equal(result.redacted_rules.includes("secret_kv"), true);
  });
});
