import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { StateFlagsRegistry } from "../src/state-flags.js";
import { MemoryStorageAdapter } from "../src/storage/memory-storage.js";
import { attachTicketRef, normalizeTicketRef } from "../src/ticket-ref.js";
import type { ReportV1 } from "../src/types.js";

describe("StateFlagsRegistry", () => {
  it("allows built-in safe flags and explicitly allowlisted custom flags", () => {
    const registry = new StateFlagsRegistry({
      allowed_flags: {
        retry_mode: { type: "enum", values: ["auto", "manual"] },
        dark_mode: { type: "boolean" },
        sdk_version: { type: "semver" },
      },
      initial: {
        offline: false,
        profile: "pos-terminal",
        low_ram: true,
        app_version: "1.2.3",
      },
    });

    assert.equal(registry.set("retry_mode", "manual"), true);
    assert.equal(registry.set("dark_mode", true), true);
    assert.equal(registry.set("sdk_version", "0.1.0"), true);

    assert.deepEqual(registry.toObject(), {
      offline: false,
      profile: "pos-terminal",
      low_ram: true,
      app_version: "1.2.3",
      retry_mode: "manual",
      dark_mode: true,
      sdk_version: "0.1.0",
    });
  });

  it("denies unknown flags, forbidden keys, and invalid values by default", () => {
    const registry = new StateFlagsRegistry({
      allowed_flags: {
        mode: { type: "enum", values: ["fast", "safe"] },
        password: { type: "boolean" },
        BadKey: { type: "boolean" },
      },
    });

    assert.equal(registry.set("unregistered", true), false);
    assert.equal(registry.set("password", true), false);
    assert.equal(registry.set("BadKey", true), false);
    assert.equal(registry.set("mode", "free text with spaces"), false);
    assert.equal(registry.set("mode", "unknown"), false);
    assert.equal(registry.set("offline", "yes"), false);
    assert.equal(registry.set("profile", "mainframe"), false);
    assert.equal(registry.set("app_version", "not-semver"), false);
    assert.deepEqual(registry.toObject(), {});
  });

  it("rejects composite forbidden keys while allowing safe business flags (F-07)", () => {
    const registry = new StateFlagsRegistry();
    for (const forbidden of [
      "customer_balance",
      "user_email",
      "payment_amount",
      "auth_token",
      "card_number",
      "customer_user_id",
      "billing_address",
      "local_salt",
      "user_passport",
      "tax_mode",
      "salary_band",
    ]) {
      assert.equal(
        registry.register(forbidden, { type: "boolean" }),
        false,
        `expected forbidden flag "${forbidden}" to be rejected`,
      );
    }

    for (const safe of ["pos_mode", "todo_filter", "printer_ready", "sync_enabled", "panel_open"]) {
      assert.equal(
        registry.register(safe, { type: "boolean" }),
        true,
        `expected safe flag "${safe}" to be accepted`,
      );
      assert.equal(registry.set(safe, true), true);
    }

    assert.equal(registry.set("offline", false), true);
    assert.equal(registry.set("profile", "pos-terminal"), true);
    assert.equal(registry.set("low_ram", true), true);
    assert.equal(registry.set("app_version", "1.0.0"), true);
  });
});

describe("ticket-ref helpers", () => {
  it("normalizes valid ticket_ref and attaches it immutably", () => {
    const baseReport: ReportV1 = {
      schema_version: "1.0",
      report_id: "550e8400-e29b-41d4-a716-446655440000",
      created_at: "2026-12-28T21:15:00Z",
      category: "ui.error",
      app: { name: "demo", version: "1.0.0" },
      breadcrumbs: [],
      environment: { runtime: "node" },
      privacy: { mode: "key-only", scrubber_version: "1.0.0", redaction_count: 0 },
    };

    const ref = normalizeTicketRef({
      provider: "control-room",
      id: "CR-142",
      url: "https://control.example.com/tickets/CR-142",
      status: "open",
    });
    const linked = attachTicketRef(baseReport, ref);

    assert.equal(baseReport.ticket_ref, undefined);
    assert.deepEqual(linked.ticket_ref, ref);
    assert.throws(() =>
      normalizeTicketRef({
        provider: "github",
        id: "owner/repo#1",
        url: "https://github.com/owner/repo/issues/1?secret=1",
      }),
    );
  });
});

describe("MemoryStorageAdapter", () => {
  it("deduplicates by report_id, orders FIFO by enqueued_at, and clones defensively", async () => {
    const storage = new MemoryStorageAdapter();
    const report: ReportV1 = {
      schema_version: "1.0",
      report_id: "550e8400-e29b-41d4-a716-446655440000",
      created_at: "2026-12-28T21:15:00Z",
      category: "ui.error",
      app: { name: "demo", version: "1.0.0" },
      breadcrumbs: [],
      environment: { runtime: "node" },
      privacy: { mode: "key-only", scrubber_version: "1.0.0", redaction_count: 0 },
    };

    const item2 = {
      report_id: "01950f4c-2a6e-7c3d-9b1f-3a4b5c6d7e8f",
      report: { ...report, report_id: "01950f4c-2a6e-7c3d-9b1f-3a4b5c6d7e8f" },
      attempts: 1,
      enqueued_at: 200,
      next_attempt_at: 1200,
      byte_size: 256,
    };
    const item1 = {
      report_id: report.report_id,
      report,
      attempts: 1,
      enqueued_at: 100,
      next_attempt_at: 1100,
      byte_size: 256,
    };

    await storage.put(item2);
    await storage.put(item1);
    item1.attempts = 99;

    const listed = await storage.list();
    assert.equal(listed.length, 2);
    assert.equal(listed[0]?.report_id, report.report_id);
    assert.equal(listed[0]?.attempts, 1);

    await storage.remove(report.report_id);
    assert.equal((await storage.list()).length, 1);
    await storage.clear();
    assert.equal((await storage.list()).length, 0);
  });
});
