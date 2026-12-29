import assert from "node:assert/strict";
import { after, before, beforeEach, describe, it } from "node:test";
import {
  createReporter,
  type PrivacyMode,
  type TransportResult,
} from "@report-any/core";
import { FRAME_CSS_TOKENS, FRAME_PARTS, FRAME_SLOTS } from "../src/styles.js";
import {
  FakeEvent,
  FakeKeyboardEvent,
  installDomHarness,
  type FakeElement,
  type InstalledDomHarness,
} from "./dom-harness.js";

let harness: InstalledDomHarness;
let ReportAnyFrameElement: typeof import("../src/element.js").ReportAnyFrameElement;
let isSafeTicketUrl: typeof import("../src/element.js").isSafeTicketUrl;

before(async () => {
  harness = installDomHarness();
  const mod = await import("../src/register.js");
  ReportAnyFrameElement = mod.ReportAnyFrameElement;
  isSafeTicketUrl = mod.isSafeTicketUrl;
});

after(() => {
  harness.cleanup();
});

beforeEach(() => {
  while (harness.document.body.firstChild) {
    harness.document.body.removeChild(harness.document.body.firstChild);
  }
  harness.document.activeElement = null;
});

function createReporterForFrame(options: {
  mode?: PrivacyMode;
  transportResult?: TransportResult;
} = {}) {
  const received: Array<{ user_note?: string }> = [];
  const reporter = createReporter({
    app: { name: "frame-el-test", version: "1.0.0", platform: "web" },
    privacy: { mode: options.mode ?? "key-only" },
    transport: {
      name: "mock",
      async send(report) {
        received.push({
          ...(report.user_note !== undefined ? { user_note: report.user_note } : {}),
        });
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
  return { reporter, received };
}

type MountedFrame = Pick<
  InstanceType<typeof ReportAnyFrameElement>,
  | "reporter"
  | "categories"
  | "locale"
  | "messages"
  | "showTrigger"
  | "shortcut"
  | "allowSanitizedNote"
  | "open"
  | "close"
  | "toggle"
  | "submit"
  | "refreshPreview"
> &
  FakeElement;

function mountFrame(attrs: Record<string, string> = {}): MountedFrame {
  const frame = harness.document.createElement("report-any-frame") as unknown as MountedFrame;
  for (const [k, v] of Object.entries(attrs)) {
    frame.setAttribute(k, v);
  }
  frame.categories = [
    { key: "checkout.payment_failed", label: "Fallo de pago" },
    { key: "ui.freeze", label: "Bloqueo" },
  ];
  harness.document.body.appendChild(frame);
  return frame;
}

describe("ReportAnyFrameElement (<report-any-frame>)", () => {
  it("renders zero textarea and zero input elements by default and with single opt-in", () => {
    const { reporter: keyOnly } = createReporterForFrame({ mode: "key-only" });

    // Default key-only
    const f1 = mountFrame();
    f1.reporter = keyOnly;
    f1.open();
    assert.equal(f1.shadowRoot?.querySelectorAll("textarea").length, 0);
    assert.equal(f1.shadowRoot?.querySelectorAll("input").length, 0);
    f1.remove();

    // Only allow-sanitized-note attribute without reporter opt-in
    const f2 = mountFrame({ "allow-sanitized-note": "" });
    f2.reporter = keyOnly;
    f2.open();
    assert.equal(f2.shadowRoot?.querySelectorAll("textarea").length, 0);
    assert.equal(f2.shadowRoot?.querySelectorAll("input").length, 0);
    f2.remove();

    // Only reporter key-only-sanitized-note without allow-sanitized-note attribute
    const { reporter: optInReporter } = createReporterForFrame({
      mode: "key-only-sanitized-note",
    });
    const f3 = mountFrame();
    f3.reporter = optInReporter;
    f3.open();
    assert.equal(f3.shadowRoot?.querySelectorAll("textarea").length, 0);
    assert.equal(f3.shadowRoot?.querySelectorAll("input").length, 0);
    f3.remove();
  });

  it("renders textarea maxlength=500, anti-PII warning, and live redaction counter under double opt-in", async () => {
    const { reporter, received } = createReporterForFrame({ mode: "key-only-sanitized-note" });
    const frame = mountFrame({ "allow-sanitized-note": "" });
    frame.reporter = reporter;
    frame.open();

    const textareas = frame.shadowRoot?.querySelectorAll("textarea") ?? [];
    assert.equal(textareas.length, 1);
    const textarea = textareas[0]!;
    assert.equal(textarea.getAttribute("maxlength"), "500");

    const warning = frame.shadowRoot?.querySelector("#ra-note-warning");
    assert.equal(
      warning?.textContent,
      "No ingreses nombres, contraseñas, teléfonos, correos ni montos",
    );

    textarea.value = "Error con alice@example.com y monto $150.00";
    textarea.dispatchEvent(new FakeEvent("input", { bubbles: true, composed: true }));

    const counter = frame.shadowRoot?.querySelector("[data-ra-redaction-count]");
    assert.match(counter?.textContent ?? "", /:\s*[2-9]/);

    const preview = frame.shadowRoot?.querySelector("[data-ra-note-preview]");
    assert.equal((preview?.textContent ?? "").includes("alice@example.com"), false);
    assert.equal((preview?.textContent ?? "").includes("$150.00"), false);

    await frame.submit();
    assert.equal(received.length, 1);
    assert.equal(received[0]?.user_note?.includes("alice@example.com"), false);
    assert.equal(received[0]?.user_note?.includes("$150.00"), false);
    frame.remove();
  });

  it("exposes all 9 parts, 4 named slots, 17 CSS tokens, and honors locale/messages/show-trigger", () => {
    const { reporter } = createReporterForFrame();
    const frame = mountFrame({ locale: "en" });
    frame.reporter = reporter;
    frame.messages = { dialogTitle: "Custom Report Title" };
    frame.open();

    const shadow = frame.shadowRoot!;
    for (const part of FRAME_PARTS) {
      assert.ok(shadow.querySelector(`[part="${part}"]`), `missing part="${part}"`);
    }
    for (const slot of FRAME_SLOTS) {
      assert.ok(shadow.querySelector(`slot[name="${slot}"]`), `missing slot name="${slot}"`);
    }

    const styleEl = shadow.querySelector("style");
    assert.ok(styleEl);
    for (const token of Object.keys(FRAME_CSS_TOKENS)) {
      assert.ok(styleEl.textContent.includes(token), `missing CSS token ${token}`);
    }
    assert.equal(shadow.querySelector(".ra-title")?.textContent, "Custom Report Title");
    assert.equal(shadow.querySelector('[part="submit-button"]')?.textContent, "Send report");

    frame.setAttribute("show-trigger", "false");
    assert.equal(shadow.querySelector('[part="trigger"]'), null);
    frame.remove();
  });

  it("supports dialog ARIA, Escape close with focus restoration, Tab focus trap, and [data-ra-ignore] shortcut blocking", () => {
    const { reporter } = createReporterForFrame();
    const externalBtn = harness.document.createElement("button");
    const ignoredSection = harness.document.createElement("section");
    ignoredSection.setAttribute("data-ra-ignore", "");
    const ignoredInput = harness.document.createElement("input");
    ignoredSection.appendChild(ignoredInput);
    harness.document.body.appendChild(externalBtn);
    harness.document.body.appendChild(ignoredSection);

    const frame = mountFrame();
    frame.reporter = reporter;

    // Shortcut blocked while focused inside [data-ra-ignore]
    ignoredInput.focus();
    const ignoredKey = new FakeKeyboardEvent("keydown", {
      key: "B",
      ctrlKey: true,
      shiftKey: true,
    });
    ignoredInput.dispatchEvent(ignoredKey);
    assert.equal(frame.shadowRoot?.querySelector('[part="dialog"]'), null);

    // Focus external button, open via shortcut
    externalBtn.focus();
    const openKey = new FakeKeyboardEvent("keydown", {
      key: "B",
      ctrlKey: true,
      shiftKey: true,
    });
    externalBtn.dispatchEvent(openKey);

    const dialog = frame.shadowRoot?.querySelector('[part="dialog"]');
    assert.ok(dialog);
    assert.equal(dialog.getAttribute("role"), "dialog");
    assert.equal(dialog.getAttribute("aria-modal"), "true");
    const labelId = dialog.getAttribute("aria-labelledby");
    assert.ok(labelId && frame.shadowRoot?.querySelector(`#${labelId}`));

    // Focus trap wraps forward and backward
    const submitBtn = frame.shadowRoot!.querySelector('[part="submit-button"]')!;
    const closeBtn = frame.shadowRoot!.querySelector(".ra-close-btn")!;
    submitBtn.focus();
    harness.document.dispatchEvent(new FakeKeyboardEvent("keydown", { key: "Tab" }));
    assert.equal(frame.shadowRoot?.activeElement, closeBtn);

    harness.document.dispatchEvent(
      new FakeKeyboardEvent("keydown", { key: "Tab", shiftKey: true }),
    );
    assert.equal(frame.shadowRoot?.activeElement, submitBtn);

    // Escape closes and restores focus to externalBtn
    harness.document.dispatchEvent(new FakeKeyboardEvent("keydown", { key: "Escape" }));
    assert.equal(frame.shadowRoot?.querySelector('[part="dialog"]'), null);
    assert.equal(harness.document.activeElement, externalBtn);

    // Disconnecting removes window/document listeners cleanly
    const beforeWinListeners = harness.window.listenerCount("keydown");
    frame.remove();
    assert.equal(harness.window.listenerCount("keydown"), beforeWinListeners - 1);
    assert.equal(harness.document.listenerCount("keydown"), 0);
  });

  it("emits composed ra:open, ra:close, ra:submitted, ra:queued, and ra:error events across all 3 outcomes (F-03)", async () => {
    const events: Array<{ type: string; detail: unknown }> = [];
    for (const type of ["ra:open", "ra:close", "ra:submitted", "ra:queued", "ra:error"]) {
      harness.document.addEventListener(type, (evt) => {
        events.push({ type, detail: (evt as { detail?: unknown }).detail });
      });
    }

    // 1. ok: true => submitted (green success) + ra:submitted
    const { reporter: okReporter } = createReporterForFrame({
      transportResult: {
        ok: true,
        status_code: 201,
        retryable: false,
        ticket_ref: {
          provider: "control-room",
          id: "CR-55",
          url: "https://tickets.example.invalid/CR-55",
          status: "open",
        },
      },
    });
    const frame = mountFrame();
    frame.reporter = okReporter;
    frame.open();
    const submitted = await frame.submit();
    assert.ok(submitted);
    assert.ok(frame.shadowRoot?.querySelector(".ra-status-success"));
    assert.equal(frame.shadowRoot?.querySelector(".ra-status-queued"), null);
    assert.equal(
      frame.shadowRoot?.querySelector(".ra-status-title")?.textContent,
      "Reporte enviado",
    );
    frame.close();

    // 2. ok: false && queued: true => queued (amber warning, NOT green) + ra:queued (es & en)
    const { reporter: queuedReporter } = createReporterForFrame({
      transportResult: {
        ok: false,
        retryable: true,
        queued: true,
        error_message: "Offline alice@example.com",
      },
    });
    frame.reporter = queuedReporter;
    frame.open();
    assert.equal(await frame.submit(), null);
    assert.equal(frame.shadowRoot?.querySelector(".ra-status-success"), null);
    const queuedBoxEs = frame.shadowRoot?.querySelector(".ra-status-queued");
    assert.ok(queuedBoxEs);
    assert.equal(
      queuedBoxEs.querySelector(".ra-status-title")?.textContent,
      "Guardado en cola local (pendiente de envío)",
    );
    assert.equal(queuedBoxEs.textContent.includes("alice@example.com"), false);
    assert.equal(frame.shadowRoot?.querySelector('[part="submit-button"]'), null);
    frame.close();

    frame.locale = "en";
    frame.open();
    assert.equal(await frame.submit(), null);
    const queuedBoxEn = frame.shadowRoot?.querySelector(".ra-status-queued");
    assert.ok(queuedBoxEn);
    assert.equal(
      queuedBoxEn.querySelector(".ra-status-title")?.textContent,
      "Saved to local queue (pending delivery)",
    );
    frame.close();

    // 3. ok: false && queued: false => error + ra:error
    const { reporter: errReporter } = createReporterForFrame({
      transportResult: {
        ok: false,
        status_code: 500,
        retryable: false,
        queued: false,
        error_message: "Server error",
      },
    });
    frame.reporter = errReporter;
    frame.open();
    assert.equal(await frame.submit(), null);
    assert.ok(frame.shadowRoot?.querySelector(".ra-status-error"));
    assert.equal(frame.shadowRoot?.querySelector(".ra-status-queued"), null);
    assert.equal(frame.shadowRoot?.querySelector(".ra-status-success"), null);

    assert.deepEqual(
      events.map((e) => e.type),
      [
        "ra:open",
        "ra:submitted",
        "ra:close",
        "ra:open",
        "ra:queued",
        "ra:close",
        "ra:open",
        "ra:queued",
        "ra:close",
        "ra:open",
        "ra:error",
      ],
    );
    const subDetail = events[1]?.detail as { report_id?: string; ticket_ref?: { id: string } };
    assert.equal(subDetail.report_id, submitted.report_id);
    assert.equal(subDetail.ticket_ref?.id, "CR-55");

    const queuedDetail = events[4]?.detail as {
      report_id?: string;
      ok?: boolean;
      queued?: boolean;
      retryable?: boolean;
      error_message?: string;
    };
    assert.ok(typeof queuedDetail.report_id === "string" && queuedDetail.report_id.length > 0);
    assert.equal(queuedDetail.ok, false);
    assert.equal(queuedDetail.queued, true);
    assert.equal(queuedDetail.retryable, true);
    assert.equal(queuedDetail.error_message?.includes("alice@example.com"), false);
    frame.remove();
  });

  it("allows ticket_ref anchor links only for clean https URLs and blocks dynamic HTML injection", async () => {
    assert.equal(isSafeTicketUrl("https://github.com/owner/repo/issues/5"), true);
    assert.equal(isSafeTicketUrl("http://github.com/owner/repo/issues/5"), false);
    assert.equal(isSafeTicketUrl("javascript:alert(1)"), false);
    assert.equal(isSafeTicketUrl("https://github.com/owner/repo/issues/5?token=1"), false);
    assert.equal(isSafeTicketUrl("https://github.com/owner/repo/issues/5#frag"), false);
    assert.equal(isSafeTicketUrl("https://user:pass@github.com/owner/repo/issues/5"), false);

    // Unsafe URLs and malicious ticket_ref.id must never produce an <a> or HTML tag,
    // even if a custom FrameReporterLike bypasses core TicketRef validation.
    const unsafeUrls = [
      "javascript:alert(1)",
      "http://example.com/ticket/1",
      "https://example.com/ticket/1?secret=abc",
      "https://example.com/ticket/1#fragment",
      "https://user:pass@example.com/ticket/1",
    ];
    for (const url of unsafeUrls) {
      const mockReporter: import("../src/controller.js").FrameReporterLike = {
        getPrivacyMode: () => "key-only",
        getSerializationOptions: () => ({ naming_convention: "snake_case" }),
        scrubNotePreview: (text) => ({ value: text, redaction_count: 0, redacted_rules: [] }),
        async buildReport() {
          throw new Error("unused");
        },
        async previewReport() {
          return {
            schema_version: "1.0",
            report_id: "11111111-1111-4111-8111-111111111111",
            created_at: "2026-12-28T00:00:00.000Z",
            category: "checkout.payment_failed",
            app: { name: "mock", version: "1.0.0" },
            breadcrumbs: [],
            environment: { runtime: "browser" },
            privacy: { mode: "key-only", scrubber_version: "1.0.0", redaction_count: 0 },
          };
        },
        async submitReport(input) {
          const report = {
            schema_version: "1.0" as const,
            report_id: "11111111-1111-4111-8111-111111111111",
            created_at: "2026-12-28T00:00:00.000Z",
            category: input.category,
            app: { name: "mock", version: "1.0.0" },
            breadcrumbs: [],
            environment: { runtime: "browser" as const },
            ticket_ref: {
              provider: "custom" as const,
              id: "<script>alert(3)</script>",
              url,
            },
            privacy: { mode: "key-only" as const, scrubber_version: "1.0.0", redaction_count: 0 },
          };
          return {
            ok: true,
            status_code: 201,
            retryable: false,
            report,
            ticket_ref: report.ticket_ref,
          };
        },
      };
      const frame = mountFrame();
      frame.reporter = mockReporter;
      frame.open();
      await frame.submit();
      assert.equal(frame.shadowRoot?.querySelectorAll("a").length, 0, `unsafe URL allowed: ${url}`);
      assert.equal(frame.shadowRoot?.querySelectorAll("script").length, 0);
      assert.ok(
        frame.shadowRoot?.querySelector(".ra-status-success")?.textContent.includes("<script>alert(3)</script>"),
      );
      frame.remove();
    }

    // Clean HTTPS URL renders safe anchor with rel="noopener noreferrer" and target="_blank"
    const { reporter: safeReporter } = createReporterForFrame({
      transportResult: {
        ok: true,
        status_code: 201,
        retryable: false,
        ticket_ref: {
          provider: "github",
          id: "owner/repo#5",
          url: "https://github.com/owner/repo/issues/5",
        },
      },
    });
    const safeFrame = mountFrame();
    safeFrame.reporter = safeReporter;
    safeFrame.messages = {
      dialogTitle: '<img src=x onerror="alert(1)">',
      triggerLabel: "<script>alert(2)</script>",
    };
    safeFrame.open();
    assert.equal(safeFrame.shadowRoot?.querySelectorAll("img").length, 0);
    assert.equal(safeFrame.shadowRoot?.querySelectorAll("script").length, 0);
    assert.equal(
      safeFrame.shadowRoot?.querySelector(".ra-title")?.textContent,
      '<img src=x onerror="alert(1)">',
    );

    await safeFrame.submit();
    const links = safeFrame.shadowRoot?.querySelectorAll("a") ?? [];
    assert.equal(links.length, 1);
    assert.equal(links[0]?.getAttribute("href"), "https://github.com/owner/repo/issues/5");
    assert.equal(links[0]?.getAttribute("target"), "_blank");
    assert.equal(links[0]?.getAttribute("rel"), "noopener noreferrer");
    safeFrame.remove();
  });
});
