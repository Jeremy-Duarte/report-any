import assert from "node:assert/strict";
import { createServer } from "node:http";
import { describe, it } from "node:test";
import { signWebhookPayload, timingSafeEqualHex, utf8Encode } from "../src/crypto/hmac.js";
import { computeErrorFingerprint } from "../src/fingerprint.js";
import { ScrubberFailureError } from "../src/privacy/invariants.js";
import { MemorySaltAdapter, type StorageLike } from "../src/privacy/salt-storage.js";
import { DomKeyOnlyRecorder } from "../src/recorders/dom-key-only.js";
import { ErrorRecorder } from "../src/recorders/error.js";
import { NavigationRecorder } from "../src/recorders/navigation.js";
import { NetworkMetaRecorder } from "../src/recorders/network-meta.js";
import { createReporter } from "../src/reporter.js";
import {
  DEFAULT_LOCAL_STORAGE_QUEUE_KEY,
  LocalStorageAdapter,
} from "../src/storage/local-storage.js";
import { HttpWebhookTransport } from "../src/transports/http-webhook.js";
import { OfflineStorageTransport } from "../src/transports/offline-storage.js";
import type {
  DomEventLike,
  DomEventTargetLike,
  ErrorEventLike,
  ErrorTargetLike,
  FetchHostLike,
  KeyResolverElement,
  NavigationTargetLike,
  ScrubberPlugin,
  TransportAdapter,
  TransportContext,
} from "../src/types.js";

const SAMPLE_JWT =
  "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U";
const VALID_PAN = "4532 0151 1283 0366";
const SAMPLE_BEARER = "Bearer sk_live_super_secret_token_987654";
const RAW_USER_ID = "raw-usr-alice-99182";
const RAW_TENANT_ID = "raw-tnt-acme-77211";
const RAW_ENTITY_ID = "raw-ent-store-55400";
const RAW_DEVICE_ID = "raw-dev-pos-33199";
const WEBHOOK_SECRET = utf8Encode("e2e-hmac-secret-very-strong-012345");

function createMemoryStorageLike(): StorageLike & { dump(): string } {
  const map = new Map<string, string>();
  return {
    getItem(key: string) {
      return map.get(key) ?? null;
    },
    setItem(key: string, value: string) {
      map.set(key, value);
    },
    removeItem(key: string) {
      map.delete(key);
    },
    dump() {
      return JSON.stringify(Object.fromEntries(map.entries()));
    },
  };
}

function hexToBase64Variants(hex: string): { b64: string; b64url: string } {
  const bytes = Buffer.from(hex, "hex");
  const b64 = bytes.toString("base64");
  const b64url = b64.replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
  return { b64, b64url };
}

describe("Reporter E2E anti-leak pipeline", () => {
  it("blocks all PII, credentials, PAN, query params, amounts, raw IDs, salt forms, and unallowed flags across storage and HTTP", async () => {
    const saltStorage = new MemorySaltAdapter();
    const backingStorage = createMemoryStorageLike();
    const queueAdapter = new LocalStorageAdapter({ storage: backingStorage });
    let online = false;

    const capturedHttp: Array<{ headers: string; body: string; sigValid: boolean }> = [];
    const server = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (chunk: Buffer) => chunks.push(chunk));
      req.on("end", async () => {
        const rawBody = Buffer.concat(chunks);
        const reportId = String(req.headers["x-report-any-id"] ?? "");
        const timestamp = Number(req.headers["x-report-any-timestamp"] ?? "0");
        const signature = String(req.headers["x-report-any-signature"] ?? "");
        const expected = await signWebhookPayload(
          WEBHOOK_SECRET,
          timestamp,
          reportId,
          new Uint8Array(rawBody),
        );
        const sigValid = timingSafeEqualHex(
          signature.startsWith("v1=") ? signature.slice(3) : "",
          expected.slice(3),
        );
        capturedHttp.push({
          headers: JSON.stringify(req.headers),
          body: rawBody.toString("utf8"),
          sigValid,
        });
        res.writeHead(201, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            ticket_ref: {
              provider: "control-room",
              id: "CR-909",
              url: "https://control-room.example.invalid/tickets/CR-909",
              status: "open",
            },
          }),
        );
      });
    });

    await new Promise<void>((resolve, reject) => {
      server.on("error", reject);
      server.listen(0, "127.0.0.1", () => resolve());
    });

    try {
      const addr = server.address();
      assert.ok(addr && typeof addr !== "string");
      const endpoint = `http://127.0.0.1:${addr.port}/ingest`;

      const domListeners = new Map<string, Array<(e: DomEventLike) => void>>();
      const domTarget: DomEventTargetLike = {
        addEventListener(type, listener) {
          const list = domListeners.get(type) ?? [];
          list.push(listener);
          domListeners.set(type, list);
        },
        removeEventListener() {},
      };

      const errListeners = new Map<string, Array<(e: ErrorEventLike) => void>>();
      const errTarget: ErrorTargetLike = {
        addEventListener(type, listener) {
          const list = errListeners.get(type) ?? [];
          list.push(listener);
          errListeners.set(type, list);
        },
        removeEventListener() {},
      };

      const navListeners = new Map<string, Array<(e: unknown) => void>>();
      const navHistory = {
        pushState() {},
        replaceState() {},
      };
      const navTarget: NavigationTargetLike = {
        addEventListener(type, listener) {
          const list = navListeners.get(type) ?? [];
          list.push(listener);
          navListeners.set(type, list);
        },
        removeEventListener() {},
        location: {
          pathname: "/orders/8811/pay",
          href: "https://user:pass@pos.example.com/orders/8811/pay?api_key=query_secret_xyz",
        },
        history: navHistory,
      };

      const fetchHost: FetchHostLike = {
        fetch: async () => ({ status: 500 }) as Response,
      };

      const offlineTransport = new OfflineStorageTransport({
        inner: new HttpWebhookTransport({
          endpoint,
          hmac: { secret: WEBHOOK_SECRET, key_id: "e2e-k1" },
          serialization: { naming_convention: "snake_case", transform_custom_keys: false },
        }),
        storage: queueAdapter,
        is_online: () => online,
      });

      const events: string[] = [];
      const reporter = createReporter({
        app: { name: "e2e-app", version: "1.2.3", platform: "node" },
        privacy: {
          mode: "key-only-sanitized-note",
          pseudonymization: {
            enabled: true,
            salt_storage: saltStorage,
            rotation_interval_days: 90,
          },
          route_patterns: ["/orders/:orderId/pay"],
        },
        state_flags: {
          allowed_flags: {
            sync_mode: { type: "enum", values: ["offline-first", "online"] },
          },
          auto_detect: false,
        },
        recorders: [
          new DomKeyOnlyRecorder({ target: domTarget }),
          new NavigationRecorder({ target: navTarget, record_initial: true }),
          new ErrorRecorder({ target: errTarget }),
          new NetworkMetaRecorder({ host: fetchHost }),
        ],
        transport: offlineTransport,
      });

      const unsubBuilt = reporter.on("report:built", () => events.push("built"));
      reporter.on("report:queued", () => events.push("queued"));
      reporter.on("report:sent", () => events.push("sent"));
      reporter.on("queue:flushed", () => events.push("flushed"));

      reporter.start();

      // Valid allowlisted flags succeed; unknown / forbidden flags are rejected.
      assert.equal(reporter.setStateFlag("profile", "pos-terminal"), true);
      assert.equal(reporter.setStateFlag("sync_mode", "offline-first"), true);
      assert.equal(reporter.setStateFlag("free_text_flag", "secret-note"), false);
      assert.equal(reporter.setStateFlag("password", "hunter2"), false);

      const subject = await reporter.setPseudonymousIds({
        user_id: RAW_USER_ID,
        tenant_id: RAW_TENANT_ID,
        entity_id: RAW_ENTITY_ID,
        device_id: RAW_DEVICE_ID,
      });
      assert.match(subject.user_token ?? "", /^usr_[0-9a-f]{12}$/);
      assert.match(subject.tenant_token ?? "", /^tnt_[0-9a-f]{12}$/);
      assert.match(subject.entity_token ?? "", /^ent_[0-9a-f]{12}$/);
      assert.match(subject.device_token ?? "", /^dev_[0-9a-f]{12}$/);

      const saltRecord = await saltStorage.load();
      assert.ok(saltRecord);
      const saltHex = saltRecord.salt_hex;
      const saltUpper = saltHex.toUpperCase();
      const { b64: saltB64, b64url: saltB64Url } = hexToBase64Variants(saltHex);

      // Fire DOM input with trapped forbidden getter
      const trappedInput: KeyResolverElement = new Proxy(
        {
          tagName: "INPUT",
          getAttribute: (name: string) =>
            name === "data-ra-key" ? "checkout.card_input" : null,
          closest: (selector: string) => (selector === "[data-ra-key]" ? trappedInput : null),
        },
        {
          get(target, prop, receiver) {
            if (prop === "value" || prop === "innerText" || prop === "textContent") {
              throw new Error(`PRIVACY_VIOLATION: accessed ${String(prop)}`);
            }
            return Reflect.get(target, prop, receiver);
          },
        },
      ) as KeyResolverElement;
      for (const listener of domListeners.get("input") ?? []) {
        listener({ target: trappedInput });
      }

      // Fire fetch with sensitive query param
      await fetchHost.fetch("https://api.example.com/orders/8811?pin=9988&secret=fetch_secret");

      // Fire error event with OS path, email, JWT, Bearer, PAN, password, amount, and salt variants
      const errWithLeaks = new Error(
        `fail alice@example.com pin=4321 password=myPassword123 ${SAMPLE_JWT} ${SAMPLE_BEARER} card ${VALID_PAN} total $499.95 ?token=qtok999 ${saltHex} ${saltUpper} ${saltB64} ${saltB64Url}`,
      );
      errWithLeaks.stack =
        "Error: boom\n    at payOrder (/home/alice/secret-repo/src/pay.ts:44:12)\n    at run (/Users/bob/app.ts:9:2)\n    at win (C:\\Users\\carol\\pos\\index.ts:3:1)";
      for (const listener of errListeners.get("error") ?? []) {
        listener({ error: errWithLeaks });
      }

      // Offline submit queues into LocalStorageAdapter
      const queuedResult = await reporter.submitReport({
        category: "checkout.payment_failed",
        user_note: `Fallo con salt ${saltB64Url} y correo bob@example.com y monto S/ 120.50`,
        metadata: {
          password: "must_be_dropped_pw",
          amount: "999.99",
          raw_user_id: RAW_USER_ID,
          local_salt: saltHex,
          leaked_hex: saltHex,
          leaked_upper: saltUpper,
          leaked_b64: saltB64,
          leaked_b64url: saltB64Url,
          workflow_stage: "confirm",
        },
      });
      assert.equal(queuedResult.ok, false);
      assert.equal(queuedResult.queued, true);
      assert.ok(backingStorage.getItem(DEFAULT_LOCAL_STORAGE_QUEUE_KEY) !== null);

      const storageDump = backingStorage.dump();

      // Now go online, flush queue, and also perform a direct online submission to get ticket_ref.
      online = true;
      const flushResult = await reporter.flushQueue();
      assert.equal(flushResult.sent, 1);
      assert.equal(flushResult.remaining, 0);

      unsubBuilt();
      const sentResult = await reporter.submitReport({
        category: "checkout.payment_failed",
        metadata: {
          workflow_stage: "retry",
        },
      });
      assert.equal(sentResult.ok, true);
      assert.equal(sentResult.report.ticket_ref?.provider, "control-room");
      assert.equal(sentResult.report.ticket_ref?.id, "CR-909");

      reporter.stop();

      // Verify events emitted (built only once before unsubBuilt)
      assert.deepEqual(events, ["built", "queued", "flushed", "sent"]);

      assert.equal(capturedHttp.length, 2);
      for (const req of capturedHttp) {
        assert.equal(req.sigValid, true);
      }

      const combinedAllSurfaces = [
        storageDump,
        ...capturedHttp.map((r) => r.body),
        ...capturedHttp.map((r) => r.headers),
      ].join("\n");

      const forbiddenSubstrings = [
        "alice@example.com",
        "bob@example.com",
        "myPassword123",
        "must_be_dropped_pw",
        "hunter2",
        "pin=4321",
        "pin=9988",
        "fetch_secret",
        "query_secret_xyz",
        "qtok999",
        SAMPLE_JWT,
        "sk_live_super_secret_token_987654",
        VALID_PAN,
        "4532015112830366",
        "499.95",
        "120.50",
        "999.99",
        "/home/alice",
        "/Users/bob",
        "C:\\Users\\carol",
        "C:\\\\Users\\\\carol",
        RAW_USER_ID,
        RAW_TENANT_ID,
        RAW_ENTITY_ID,
        RAW_DEVICE_ID,
        saltHex,
        saltUpper,
        saltB64,
        saltB64Url,
        "free_text_flag",
        "secret-note",
      ];

      for (const secret of forbiddenSubstrings) {
        assert.equal(
          combinedAllSurfaces.includes(secret),
          false,
          `SECURITY LEAK DETECTED: found forbidden substring "${secret}"`,
        );
      }

      // Note: user_note had RAW_USER_ID only as free text; pseudonymized token must appear, not raw ID in subject/metadata.
      const parsedSent = JSON.parse(capturedHttp[0]!.body) as Record<string, unknown>;
      assert.equal(
        typeof parsedSent.error_fingerprint === "string" &&
          /^[a-f0-9]{64}$/.test(parsedSent.error_fingerprint),
        true,
      );
      assert.deepEqual(parsedSent.state_flags, {
        profile: "pos-terminal",
        sync_mode: "offline-first",
      });
      assert.deepEqual(parsedSent.subject, subject);
      assert.equal(
        JSON.stringify(parsedSent.metadata).includes(RAW_USER_ID),
        false,
      );
      const privacy = parsedSent.privacy as { redaction_count: number; redacted_rules?: string[] };
      assert.ok(privacy.redaction_count > 0);
      for (const expectedRule of [
        "jwt",
        "bearer",
        "pan",
        "email",
        "secret_kv",
        "query_param",
        "currency_amount",
        "local_salt_leak",
      ]) {
        assert.equal(
          privacy.redacted_rules?.includes(expectedRule) ?? false,
          true,
          `expected privacy.redacted_rules to include "${expectedRule}"`,
        );
      }
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it("forbids user_note in key-only mode, rotates pseudonym salt, clears breadcrumbs, and fails closed on scrubber error", async () => {
    const saltStorage = new MemorySaltAdapter();
    const reporter = createReporter({
      app: { name: "policy-app", version: "1.0.0", platform: "node" },
      privacy: {
        mode: "key-only",
        pseudonymization: { enabled: true, salt_storage: saltStorage },
      },
      transport: {
        name: "noop",
        async send() {
          return { ok: true, status_code: 200, retryable: false };
        },
      },
    });

    await assert.rejects(
      () => reporter.buildReport({ category: "ui.test", user_note: "not allowed" }),
      /forbidden/,
    );

    const firstIds = await reporter.setPseudonymousIds({ user_id: RAW_USER_ID });
    const rotated = await reporter.rotatePseudonymSalt();
    assert.notEqual(rotated.epoch, firstIds.salt_epoch);

    const afterRotate = await reporter.setPseudonymousIds({ user_id: RAW_USER_ID });
    assert.notEqual(afterRotate.user_token, firstIds.user_token);

    reporter.recordBreadcrumb({
      type: "ui",
      action: "click",
      target_key: "checkout.btn",
      target_source: "data-ra-key",
    });
    assert.equal(reporter.getSnapshot().length, 1);
    reporter.clearBreadcrumbs();
    assert.equal(reporter.getSnapshot().length, 0);

    const badScrubber: ScrubberPlugin = {
      name: "explode",
      version: "1.0.0",
      scrub() {
        throw new Error("fatal");
      },
    };
    const failingReporter = createReporter({
      app: { name: "fail-app", version: "1.0.0", platform: "node" },
      scrubbers: [badScrubber],
      transport: {
        name: "noop",
        async send() {
          throw new Error("transport must not be called");
        },
      },
    });

    await assert.rejects(
      () => failingReporter.submitReport({ category: "ui.test" }),
      (err: unknown) => err instanceof ScrubberFailureError && err.scrubber_name === "explode",
    );
  });

  it("exposes read-only privacy mode, serialization options, live note preview scrubbing, and silent previewReport", async () => {
    const builtEvents: string[] = [];
    const reporter = createReporter({
      app: { name: "preview-app", version: "1.0.0", platform: "node" },
      serialization: { naming_convention: "camelCase", transform_custom_keys: true },
      privacy: { mode: "key-only-sanitized-note" },
      transport: {
        name: "noop",
        async send() {
          return { ok: true, status_code: 200, retryable: false };
        },
      },
    });
    reporter.on("report:built", (payload) => {
      builtEvents.push(payload.report.report_id);
    });

    assert.equal(reporter.getPrivacyMode(), "key-only-sanitized-note");
    const ser = reporter.getSerializationOptions();
    assert.deepEqual(ser, { naming_convention: "camelCase", transform_custom_keys: true });
    ser.naming_convention = "snake_case";
    assert.equal(reporter.getSerializationOptions().naming_convention, "camelCase");

    const scrubbed = reporter.scrubNotePreview(
      `Correo alice@example.com total $99.50 ${"x".repeat(600)}`,
    );
    assert.equal(scrubbed.value.length, 500);
    assert.equal(scrubbed.value.includes("alice@example.com"), false);
    assert.equal(scrubbed.value.includes("$99.50"), false);
    assert.ok(scrubbed.redaction_count >= 2);
    assert.ok(scrubbed.redacted_rules.includes("email"));
    assert.ok(scrubbed.redacted_rules.includes("currency_amount"));

    const preview = await reporter.previewReport({
      category: "ui.preview_check",
      user_note: "Contacto bob@example.com",
    });
    assert.equal(preview.user_note?.includes("bob@example.com"), false);
    assert.equal(builtEvents.length, 0);

    const built = await reporter.buildReport({ category: "ui.preview_check" });
    assert.equal(builtEvents.length, 1);
    assert.equal(builtEvents[0], built.report_id);
  });

  it("preserves active route across network and error breadcrumbs (F-04)", async () => {
    const fetchHost: FetchHostLike = {
      fetch: async () => ({ status: 500 }) as Response,
    };

    const reporter = createReporter({
      app: { name: "route-app", version: "1.0.0", platform: "web" },
      recorders: [new NetworkMetaRecorder({ host: fetchHost })],
      transport: {
        name: "noop",
        async send() {
          return { ok: true, status_code: 200, retryable: false };
        },
      },
    });
    reporter.start();

    reporter.recordBreadcrumb({
      type: "navigation",
      action: "route.change",
      target_key: "route.checkout",
      target_source: "route",
      route: "/checkout",
    });

    await fetchHost.fetch("https://api.example.com/api/pos-check");
    const captured = await reporter.captureError(new Error("POS timeout"));
    const report = await reporter.buildReport({ category: "checkout.payment_failed" });

    assert.equal(report.environment.route, "/checkout");
    const networkCrumb = report.breadcrumbs.find((c) => c.type === "network");
    const errorCrumb = report.breadcrumbs.find((c) => c.type === "error");
    assert.equal(networkCrumb?.route, "/api/pos-check");
    assert.equal(errorCrumb?.route, "/checkout");

    assert.ok(report.error);
    const expectedFp = await computeErrorFingerprint({
      error: report.error,
      route: "/checkout",
      target_key: "runtime.error",
    });
    const wrongFp = await computeErrorFingerprint({
      error: report.error,
      route: "/api/pos-check",
      target_key: "runtime.error",
    });
    assert.equal(report.error_fingerprint, expectedFp);
    assert.equal(captured.error_fingerprint, expectedFp);
    assert.notEqual(report.error_fingerprint, wrongFp);

    // Explicit setRoute() updates currentRoute and resists subsequent network/error breadcrumbs.
    assert.equal(reporter.setRoute("/settings/42"), "/settings/:id");
    await fetchHost.fetch("https://api.example.com/api/heartbeat");
    reporter.recordBreadcrumb({
      type: "error",
      action: "error.captured",
      target_key: "runtime.error",
      route: "/transient/99",
    });
    const afterSetRoute = await reporter.buildReport({ category: "ui.check" });
    assert.equal(afterSetRoute.environment.route, "/settings/:id");

    reporter.stop();
  });

  it("redacts registered and unregistered raw subject IDs in Express-like payloads and clears them on destroy (F-06)", async () => {
    const saltStorage = new MemorySaltAdapter();
    const reporter = createReporter({
      app: { name: "express-app", version: "1.0.0", platform: "node" },
      privacy: {
        mode: "key-only-sanitized-note",
        pseudonymization: {
          enabled: true,
          salt_storage: saltStorage,
          rotation_interval_days: "session",
        },
      },
      transport: {
        name: "noop",
        async send() {
          return { ok: true, status_code: 200, retryable: false };
        },
      },
    });

    const subject = await reporter.setPseudonymousIds({
      user_id: "raw-backend-user-42",
      tenant_id: "tenant-acme-9",
    });
    assert.match(subject.user_token ?? "", /^usr_[0-9a-f]{12}$/);
    assert.match(subject.tenant_token ?? "", /^tnt_[0-9a-f]{12}$/);

    reporter.recordBreadcrumb({
      type: "custom",
      action: "order.check",
      target_key: "orders.verify",
      meta: {
        detail: "userId=raw-backend-user-42 tenant=tenant-acme-9",
      },
    });
    await reporter.captureError(
      new Error("Access denied for userId=raw-backend-user-42 tenant=tenant-acme-9 user_id=alice-999"),
    );

    const report = await reporter.buildReport({
      category: "auth.access_denied",
      user_note: "Failed for raw-backend-user-42 and tenant-acme-9 with user_id=alice-999",
      metadata: {
        summary: "raw-backend-user-42 / tenant-acme-9 / user_id=alice-999",
      },
    });

    const serialized = JSON.stringify(report);
    assert.equal(serialized.includes("raw-backend-user-42"), false);
    assert.equal(serialized.includes("tenant-acme-9"), false);
    assert.equal(serialized.includes("alice-999"), false);
    assert.equal(serialized.includes("[REDACTED:subject_id]"), true);
    assert.deepEqual(report.subject, subject);
    assert.equal(report.privacy.redacted_rules?.includes("subject_id"), true);
    assert.equal(report.privacy.redacted_rules?.includes("subject_id_kv"), true);
    assert.ok(report.privacy.redaction_count > 0);

    // clear() removes in-memory subject IDs and subject tokens
    reporter.clear();
    const afterClear = await reporter.buildReport({
      category: "ui.check",
      user_note: "clean check",
    });
    assert.equal(afterClear.subject, undefined);
    reporter.destroy();
  });

  it("forwards now_ms and signal in Reporter.flushQueue while preserving zero-arg behavior (F-18)", async () => {
    let clock = 1_000;
    const seenSignals: Array<AbortSignal | undefined> = [];
    let shouldRetry = true;

    const inner: TransportAdapter = {
      name: "spy-inner",
      async send(_report, ctx: TransportContext) {
        seenSignals.push(ctx.signal);
        if (shouldRetry) {
          return { ok: false, status_code: 503, retryable: true, error_message: "down" };
        }
        return { ok: true, status_code: 200, retryable: false };
      },
    };

    const offlineTransport = new OfflineStorageTransport({
      inner,
      is_online: () => true,
      queue_options: {
        base_backoff_ms: 500,
        max_attempts: 3,
        jitter_ratio: 0,
        now: () => clock,
        random: () => 0.5,
      },
    });

    const reporter = createReporter({
      app: { name: "flush-app", version: "1.0.0", platform: "node" },
      transport: offlineTransport,
    });

    // Zero-argument backwards-compatible call on empty queue
    assert.deepEqual(await reporter.flushQueue(), { sent: 0, failed: 0, remaining: 0 });

    // Trigger retryable failure so item is queued with next_attempt_at = 1_500
    const queued = await reporter.submitReport({ category: "ui.flush_check" });
    assert.equal(queued.queued, true);
    seenSignals.length = 0;

    shouldRetry = false;
    const controller = new AbortController();

    // Before due time (now_ms: 1_200 < 1_500), nothing is sent
    const earlyFlush = await reporter.flushQueue({ now_ms: 1_200, signal: controller.signal });
    assert.deepEqual(earlyFlush, { sent: 0, failed: 0, remaining: 1 });
    assert.equal(seenSignals.length, 0);

    // At due time (now_ms: 1_500), item is sent and exact AbortSignal is forwarded
    const dueFlush = await reporter.flushQueue({ now_ms: 1_500, signal: controller.signal });
    assert.deepEqual(dueFlush, { sent: 1, failed: 0, remaining: 0 });
    assert.equal(seenSignals.length, 1);
    assert.equal(seenSignals[0], controller.signal);
    assert.equal(seenSignals[0]?.aborted, false);

    // Non-flushable transport emits queue:flushed with zero counts
    const flushedEvents: Array<{ sent: number; failed: number; remaining: number }> = [];
    const plainReporter = createReporter({
      app: { name: "plain-app", version: "1.0.0", platform: "node" },
      transport: inner,
    });
    plainReporter.on("queue:flushed", (payload) => flushedEvents.push(payload));
    const plainResult = await plainReporter.flushQueue({ now_ms: 2_000, signal: controller.signal });
    assert.deepEqual(plainResult, { sent: 0, failed: 0, remaining: 0 });
    assert.deepEqual(flushedEvents, [{ sent: 0, failed: 0, remaining: 0 }]);

    // Verify aborted signal identity is preserved
    shouldRetry = true;
    await reporter.submitReport({ category: "ui.flush_abort_check" });
    seenSignals.length = 0;
    shouldRetry = false;
    const abortedController = new AbortController();
    abortedController.abort();
    await reporter.flushQueue({ now_ms: 5_000, signal: abortedController.signal });
    assert.equal(seenSignals.length, 1);
    assert.equal(seenSignals[0], abortedController.signal);
    assert.equal(seenSignals[0]?.aborted, true);
  });
});
