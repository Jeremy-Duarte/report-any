import { createServer } from "node:http";
import {
  HttpWebhookTransport,
  MemoryStorageAdapter,
  OfflineStorageTransport,
  createReporter,
  signWebhookPayload,
  timingSafeEqualHex,
  utf8Encode,
} from "../../packages/core/dist/src/index.js";

const WEBHOOK_SECRET = "demo-local-hmac-secret-do-not-hardcode-in-prod";
const KEY_ID = "demo-key-1";

function startLocalReceiver() {
  return new Promise((resolve, reject) => {
    const server = createServer((req, res) => {
      if (req.method !== "POST" || req.url !== "/v1/reports") {
        res.writeHead(404).end();
        return;
      }

      const chunks = [];
      req.on("data", (chunk) => chunks.push(chunk));
      req.on("end", async () => {
        try {
          const rawBody = Buffer.concat(chunks);
          const reportId = String(req.headers["x-report-any-id"] ?? "");
          const timestamp = Number(req.headers["x-report-any-timestamp"] ?? "0");
          const signature = String(req.headers["x-report-any-signature"] ?? "");
          const naming = String(req.headers["x-report-any-naming"] ?? "");

          const expected = await signWebhookPayload(
            WEBHOOK_SECRET,
            timestamp,
            reportId,
            new Uint8Array(rawBody),
          );
          const sigHex = signature.startsWith("v1=") ? signature.slice(3) : "";
          const expHex = expected.slice(3);
          const sigValid = timingSafeEqualHex(sigHex, expHex);

          if (!sigValid) {
            res.writeHead(401, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ error: "invalid_signature" }));
            return;
          }

          const payload = JSON.parse(rawBody.toString("utf8"));
          console.log("[receiver] verified report:", {
            report_id: payload.report_id,
            naming,
            signature_valid: sigValid,
            error_fingerprint: payload.error_fingerprint,
            state_flags: payload.state_flags,
            subject: payload.subject,
            redaction_count: payload.privacy?.redaction_count,
          });

          res.writeHead(201, { "Content-Type": "application/json" });
          res.end(
            JSON.stringify({
              ticket_ref: {
                provider: "github",
                id: "Jeremy-Duarte/report-any#3",
                url: "https://github.com/Jeremy-Duarte/report-any/issues/3",
                status: "open",
              },
            }),
          );
        } catch (err) {
          res.writeHead(500).end(String(err));
        }
      });
    });

    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (!address || typeof address === "string") {
        reject(new Error("Unexpected server address"));
        return;
      }
      resolve({ server, endpoint: `http://127.0.0.1:${address.port}/v1/reports` });
    });
  });
}

async function main() {
  const { server, endpoint } = await startLocalReceiver();
  try {
    const transport = new OfflineStorageTransport({
      inner: new HttpWebhookTransport({
        endpoint,
        hmac: { secret: utf8Encode(WEBHOOK_SECRET), key_id: KEY_ID },
        serialization: { naming_convention: "snake_case", transform_custom_keys: false },
        timeout_ms: 5_000,
      }),
      storage: new MemoryStorageAdapter(),
    });

    const reporter = createReporter({
      app: {
        name: "node-headless-demo",
        version: "1.0.0",
        environment: "test",
        platform: "node",
      },
      privacy: {
        mode: "key-only",
        pseudonymization: { enabled: true, rotation_interval_days: "session" },
      },
      state_flags: {
        allowed_flags: {
          sync_mode: { type: "enum", values: ["batch", "realtime"] },
        },
      },
      transport,
    });

    reporter.start();
    reporter.setStateFlag("profile", "headless");
    reporter.setStateFlag("sync_mode", "batch");
    await reporter.setPseudonymousIds({
      user_id: "operator-42",
      tenant_id: "tenant-acme",
      device_id: "pos-box-07",
    });

    reporter.recordBreadcrumb({
      type: "navigation",
      action: "route.change",
      target_key: "route.orders.pay",
      target_source: "route",
      route: "/orders/998811/pay?token=must_be_stripped",
    });
    reporter.recordBreadcrumb({
      type: "ui",
      action: "click",
      target_key: "checkout.submit_btn",
      target_source: "data-ra-key",
    });

    const captured = await reporter.captureError(
      new Error("Gateway timeout for alice@example.com with token=secret123"),
      { target_key: "checkout.submit_btn" },
    );

    const submission = await reporter.submitReport({
      category: "checkout.payment_failed",
      metadata: {
        flowStep: "confirm",
        retryCount: 1,
      },
    });

    reporter.stop();

    console.log("[demo] submission result:", {
      ok: submission.ok,
      status_code: submission.status_code,
      report_id: submission.report.report_id,
      error_fingerprint: captured.error_fingerprint,
      ticket_ref: submission.report.ticket_ref,
    });
  } finally {
    await new Promise((resolve) => server.close(() => resolve()));
  }
}

await main();
