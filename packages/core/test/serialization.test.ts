import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { normalizeReportKeys, serializeReport } from "../src/serialization.js";
import type { ReportV1 } from "../src/types.js";

function createSampleReport(): ReportV1 {
  return {
    schema_version: "1.0",
    report_id: "01950f4c-2a6e-7c3d-9b1f-3a4b5c6d7e8f",
    created_at: "2026-12-28T21:30:45.125Z",
    category: "checkout.payment_failed",
    user_note: "Boton sin respuesta",
    app: {
      name: "storefront-web",
      version: "2.4.1",
      build_id: "abc1234",
      platform: "web",
    },
    subject: {
      user_token: "usr_9a3f1c0e4b21",
      tenant_token: "tnt_44b2c910a8e1",
      salt_epoch: "2026-Q4",
    },
    state_flags: {
      offline: false,
      low_ram: true,
      app_version: "2.4.1",
      custom_flag_name: "enabled",
    },
    breadcrumbs: [
      {
        seq: 1,
        ts: "2026-12-28T21:30:44.000Z",
        type: "network",
        action: "http.request",
        target_key: "api.orders.pay",
        target_source: "api",
        http_method: "POST",
        http_status: 502,
        duration_ms: 420,
        meta: {
          business_code: "retry_ok",
          attemptNumber: 2,
        },
      },
    ],
    environment: {
      runtime: "browser",
      os_family: "Linux",
      browser_family: "Chromium 135",
      viewport: { width: 1440, height: 900 },
    },
    error: {
      name: "NetworkError",
      message: "Gateway error",
      stack_frames: [
        {
          fn: "submitPayment",
          file: "src/checkout.ts",
          line: 10,
          column: 4,
          in_app: true,
        },
      ],
    },
    error_fingerprint: "9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08",
    ticket_ref: {
      provider: "github",
      id: "owner/repo#1",
      linked_at: "2026-12-28T21:31:00Z",
      meta: {
        custom_queue: "payments",
      },
    },
    metadata: {
      business_step: "confirm",
      orderRetryCount: 2,
      nested_map: {
        inner_key: "value-ok",
      },
    },
    attachments: [
      {
        id: "att_1",
        kind: "diagnostic",
        mime_type: "application/json",
        size_bytes: 512,
        sha256: "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
        storage_uri: "s3://bucket/att_1.json",
        redacted: true,
      },
    ],
    privacy: {
      mode: "key-only-sanitized-note",
      scrubber_version: "1.0.0",
      redaction_count: 1,
      redacted_rules: ["email"],
      key_policy: "data-attr-only",
      pseudonymized: true,
    },
  };
}

describe("serialization", () => {
  it("defaults to canonical snake_case with deep cloning", () => {
    const report = createSampleReport();
    const out = serializeReport(report);
    assert.deepEqual(out, report);
    assert.notEqual(out, report);
    assert.notEqual(out.metadata, report.metadata);
  });

  it("serializes contract keys to camelCase while preserving custom business keys by default", () => {
    const report = createSampleReport();
    const camel = serializeReport(report, { naming_convention: "camelCase" });

    assert.equal(camel.schemaVersion, "1.0");
    assert.equal(camel.reportId, report.report_id);
    assert.equal(camel.createdAt, report.created_at);
    assert.equal(camel.userNote, report.user_note);
    assert.equal(camel.errorFingerprint, report.error_fingerprint);

    const app = camel.app as Record<string, unknown>;
    assert.equal(app.buildId, "abc1234");

    const subject = camel.subject as Record<string, unknown>;
    assert.equal(subject.userToken, "usr_9a3f1c0e4b21");
    assert.equal(subject.saltEpoch, "2026-Q4");

    const stateFlags = camel.stateFlags as Record<string, unknown>;
    assert.equal(stateFlags.lowRam, true);
    assert.equal(stateFlags.appVersion, "2.4.1");
    assert.equal(stateFlags.custom_flag_name, "enabled");

    const crumbs = camel.breadcrumbs as Record<string, unknown>[];
    assert.equal(crumbs[0]?.targetKey, "api.orders.pay");
    assert.equal(crumbs[0]?.httpStatus, 502);
    assert.deepEqual(crumbs[0]?.meta, { business_code: "retry_ok", attemptNumber: 2 });

    const error = camel.error as Record<string, unknown>;
    const frames = error.stackFrames as Record<string, unknown>[];
    assert.equal(frames[0]?.inApp, true);

    const ticketRef = camel.ticketRef as Record<string, unknown>;
    assert.equal(ticketRef.linkedAt, "2026-12-28T21:31:00Z");
    assert.deepEqual(ticketRef.meta, { custom_queue: "payments" });

    assert.deepEqual(camel.metadata, report.metadata);

    const attachments = camel.attachments as Record<string, unknown>[];
    assert.equal(attachments[0]?.mimeType, "application/json");
    assert.equal(attachments[0]?.sizeBytes, 512);
    assert.equal(attachments[0]?.storageUri, "s3://bucket/att_1.json");

    const privacy = camel.privacy as Record<string, unknown>;
    assert.equal(privacy.scrubberVersion, "1.0.0");
    assert.equal(privacy.redactionCount, 1);

    const roundTrip = normalizeReportKeys(camel);
    assert.deepEqual(roundTrip, report);
  });

  it("transforms custom keys when transform_custom_keys is true", () => {
    const report = createSampleReport();
    const camel = serializeReport(report, {
      naming_convention: "camelCase",
      transform_custom_keys: true,
    });

    const stateFlags = camel.stateFlags as Record<string, unknown>;
    assert.equal(stateFlags.customFlagName, "enabled");

    const meta = camel.metadata as Record<string, unknown>;
    assert.equal(meta.businessStep, "confirm");
    assert.deepEqual(meta.nestedMap, { innerKey: "value-ok" });

    const normalized = normalizeReportKeys(camel, {
      transform_custom_keys: true,
    }) as Record<string, unknown>;
    const normMeta = normalized.metadata as Record<string, unknown>;
    assert.equal(normMeta.business_step, "confirm");
    assert.equal(normMeta.order_retry_count, 2);
    assert.deepEqual(normMeta.nested_map, { inner_key: "value-ok" });
    const normFlags = normalized.state_flags as Record<string, unknown>;
    assert.equal(normFlags.custom_flag_name, "enabled");
  });
});
