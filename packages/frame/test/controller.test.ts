import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  MemorySaltAdapter,
  createReporter,
  type NamingConvention,
  type PrivacyMode,
  type ScrubberPlugin,
  type TransportResult,
} from "@report-any/core";
import { FrameController, MAX_SANITIZED_NOTE_LENGTH } from "../src/controller.js";

const SAMPLE_CATEGORIES = [
  { key: "checkout.payment_failed", label: "Fallo de pago" },
  { key: "ui.freeze", label: "Pantalla bloqueada" },
] as const;

function createTestReporter(options: {
  mode?: PrivacyMode;
  naming?: NamingConvention;
  transportResult?: TransportResult;
  throwOnSend?: boolean;
  scrubbers?: readonly ScrubberPlugin[];
}) {
  const sent: Array<{ category: string; user_note?: string }> = [];
  const reporter = createReporter({
    app: { name: "frame-controller-test", version: "1.0.0", platform: "node" },
    serialization: {
      naming_convention: options.naming ?? "snake_case",
      transform_custom_keys: false,
    },
    privacy: {
      mode: options.mode ?? "key-only",
      pseudonymization: {
        enabled: true,
        salt_storage: new MemorySaltAdapter(),
        rotation_interval_days: "session",
      },
    },
    state_flags: {
      auto_detect: false,
      initial: { profile: "pos-terminal", offline: true },
    },
    ...(options.scrubbers ? { scrubbers: options.scrubbers } : {}),
    transport: {
      name: "mock",
      async send(report) {
        sent.push({
          category: report.category,
          ...(report.user_note !== undefined ? { user_note: report.user_note } : {}),
        });
        if (options.throwOnSend) {
          throw new Error("network crash with alice@example.com");
        }
        return (
          options.transportResult ?? {
            ok: true,
            status_code: 201,
            retryable: false,
          }
        );
      },
    },
  });
  return { reporter, sent };
}

describe("FrameController (headless)", () => {
  it("transitions through closed, open, submitting, submitted, and error states", async () => {
    const states: string[] = [];
    const { reporter } = createTestReporter({
      transportResult: {
        ok: true,
        status_code: 201,
        retryable: false,
        ticket_ref: {
          provider: "github",
          id: "owner/repo#5",
          url: "https://github.com/owner/repo/issues/5",
          status: "open",
        },
      },
    });

    const controller = new FrameController({ reporter, categories: SAMPLE_CATEGORIES });
    controller.subscribe((snap) => states.push(snap.state));

    assert.equal(controller.getState(), "closed");
    controller.open("ui.freeze");
    assert.equal(controller.getSnapshot().selected_category, "ui.freeze");

    const summary = await controller.submit();
    assert.ok(summary);
    assert.equal(summary.ticket_ref?.id, "owner/repo#5");
    assert.equal(controller.getState(), "submitted");

    controller.close();
    assert.equal(controller.getState(), "closed");
    assert.equal(controller.getSnapshot().submission, null);

    controller.toggle();
    assert.equal(controller.getState(), "open");
    controller.toggle();
    assert.equal(controller.getState(), "closed");

    assert.deepEqual(states, ["open", "submitting", "submitted", "closed", "open", "closed"]);
  });

  it("enforces closed semantic categories and rejects invalid SemanticKeys", () => {
    assert.throws(
      () => new FrameController({ categories: [{ key: "INVALID KEY!", label: "Bad" }] }),
      /SemanticKey/,
    );

    const controller = new FrameController({ categories: SAMPLE_CATEGORIES });
    controller.open();
    assert.equal(controller.getSnapshot().selected_category, "checkout.payment_failed");
    assert.equal(controller.selectCategory("unlisted.category"), false);
    assert.equal(controller.getSnapshot().selected_category, "checkout.payment_failed");
    assert.equal(controller.selectCategory("ui.freeze"), true);
    assert.equal(controller.getSnapshot().selected_category, "ui.freeze");
  });

  it("builds read-only JSON previews in snake_case and camelCase", async () => {
    for (const naming of ["snake_case", "camelCase"] as const) {
      const { reporter } = createTestReporter({ naming });
      await reporter.setPseudonymousIds({ user_id: "cashier-01" });
      reporter.recordBreadcrumb({
        type: "ui",
        action: "click",
        target_key: "checkout.pay_btn",
        target_source: "data-ra-key",
      });
      await reporter.captureError(new Error("boom with alice@example.com"));

      const controller = new FrameController({ reporter, categories: SAMPLE_CATEGORIES });
      controller.open();
      const preview = await controller.refreshPreview();
      assert.ok(preview);
      assert.equal(preview.naming_convention, naming);

      const parsed = JSON.parse(preview.json) as Record<string, unknown>;
      assert.ok(Array.isArray(parsed.breadcrumbs));
      assert.ok(parsed.subject && typeof parsed.subject === "object");

      if (naming === "snake_case") {
        assert.ok("state_flags" in parsed);
        assert.match(String(parsed.error_fingerprint), /^[a-f0-9]{64}$/);
        assert.ok((parsed.privacy as { redaction_count: number }).redaction_count > 0);
      } else {
        assert.ok("stateFlags" in parsed);
        assert.match(String(parsed.errorFingerprint), /^[a-f0-9]{64}$/);
        assert.ok((parsed.privacy as { redactionCount: number }).redactionCount > 0);
      }
    }
  });

  it("enforces strict double opt-in for sanitized notes, clamps to 500 chars, and counts live redactions", async () => {
    // 1. Default key-only + allow_sanitized_note: false => disabled
    const { reporter: keyOnlyReporter } = createTestReporter({ mode: "key-only" });
    const c1 = new FrameController({
      reporter: keyOnlyReporter,
      categories: SAMPLE_CATEGORIES,
      allow_sanitized_note: false,
    });
    assert.equal(c1.isNoteEnabled(), false);

    // 2. key-only + allow_sanitized_note: true => STILL disabled
    const c2 = new FrameController({
      reporter: keyOnlyReporter,
      categories: SAMPLE_CATEGORIES,
      allow_sanitized_note: true,
    });
    assert.equal(c2.isNoteEnabled(), false);
    const ignored = c2.setUserNote("alice@example.com");
    assert.equal(ignored.enabled, false);
    assert.equal(ignored.raw_length, 0);

    // 3. key-only-sanitized-note + allow_sanitized_note: false => STILL disabled
    const { reporter: noteReporter, sent } = createTestReporter({
      mode: "key-only-sanitized-note",
    });
    const c3 = new FrameController({
      reporter: noteReporter,
      categories: SAMPLE_CATEGORIES,
      allow_sanitized_note: false,
    });
    assert.equal(c3.isNoteEnabled(), false);

    // 4. Both opt-ins active => enabled, clamped at 500, scrubbed live
    const c4 = new FrameController({
      reporter: noteReporter,
      categories: SAMPLE_CATEGORIES,
      allow_sanitized_note: true,
    });
    assert.equal(c4.isNoteEnabled(), true);
    c4.open();

    const noteState = c4.setUserNote(
      `Correo bob@example.com monto $45.00 ${"a".repeat(600)}`,
    );
    assert.equal(noteState.enabled, true);
    assert.equal(noteState.raw_length, MAX_SANITIZED_NOTE_LENGTH);
    assert.equal(noteState.sanitized_preview.includes("bob@example.com"), false);
    assert.equal(noteState.sanitized_preview.includes("$45.00"), false);
    assert.ok(noteState.redaction_count >= 2);
    assert.ok(noteState.redacted_rules.includes("email"));
    assert.ok(noteState.redacted_rules.includes("currency_amount"));

    // Submitting sends sanitized note and wipes local state
    await c4.submit();
    assert.equal(sent.length, 1);
    assert.equal(sent[0]?.user_note?.includes("bob@example.com"), false);
    assert.equal(sent[0]?.user_note?.length, MAX_SANITIZED_NOTE_LENGTH);
    assert.equal(c4.getSnapshot().note.raw_length, 0);

    // Toggling off opt-in immediately clears note state
    c4.open();
    c4.setUserNote("texto temporal");
    assert.ok(c4.getSnapshot().note.raw_length > 0);
    c4.setAllowSanitizedNote(false);
    assert.equal(c4.isNoteEnabled(), false);
    assert.equal(c4.getSnapshot().note.raw_length, 0);
  });

  it("handles transport failure and thrown errors with safe sanitized messages", async () => {
    const { reporter: failing } = createTestReporter({
      transportResult: {
        ok: false,
        status_code: 400,
        retryable: false,
        error_message: "Rejected for alice@example.com token=secret123",
      },
    });
    const c1 = new FrameController({ reporter: failing, categories: SAMPLE_CATEGORIES });
    c1.open();
    const res1 = await c1.submit();
    assert.equal(res1, null);
    assert.equal(c1.getState(), "error");
    const err1 = c1.getSnapshot().error_message ?? "";
    assert.equal(err1.includes("alice@example.com"), false);
    assert.equal(err1.includes("secret123"), false);

    c1.resetToOpen();
    assert.equal(c1.getState(), "open");
    assert.equal(c1.getSnapshot().error_message, null);

    const { reporter: throwing } = createTestReporter({ throwOnSend: true });
    const c2 = new FrameController({ reporter: throwing, categories: SAMPLE_CATEGORIES });
    c2.open();
    const res2 = await c2.submit();
    assert.equal(res2, null);
    assert.equal(c2.getState(), "error");
    assert.equal((c2.getSnapshot().error_message ?? "").includes("alice@example.com"), false);

    const noReporter = new FrameController({ categories: SAMPLE_CATEGORIES });
    noReporter.open();
    assert.equal(await noReporter.submit(), null);
    assert.equal(noReporter.getState(), "error");
  });

  it("separates queued state from submitted and sanitizes queued error_message (F-03)", async () => {
    const states: string[] = [];
    const { reporter: queuedReporter } = createTestReporter({
      transportResult: {
        ok: false,
        retryable: true,
        queued: true,
        error_message: "Offline for alice@example.com token=secret123",
      },
    });
    const controller = new FrameController({
      reporter: queuedReporter,
      categories: SAMPLE_CATEGORIES,
      locale: "es",
    });
    controller.subscribe((snap) => states.push(snap.state));
    controller.open();

    const summary = await controller.submit();
    assert.equal(summary, null);
    const snap = controller.getSnapshot();
    assert.equal(snap.state, "queued");
    assert.equal(snap.submission, null);
    assert.ok(snap.queued);
    assert.equal(snap.queued.ok, false);
    assert.equal(snap.queued.queued, true);
    assert.equal(snap.queued.retryable, true);
    assert.equal(snap.queued.error_message?.includes("alice@example.com"), false);
    assert.equal(snap.queued.error_message?.includes("secret123"), false);
    assert.equal(snap.messages.queuedTitle, "Guardado en cola local (pendiente de envío)");
    assert.deepEqual(states, ["open", "submitting", "queued"]);

    controller.setLocale("en");
    assert.equal(controller.getMessages().queuedTitle, "Saved to local queue (pending delivery)");

    controller.close();
    assert.equal(controller.getSnapshot().queued, null);
  });
});
