import { createServer } from "node:http";
import { pathToFileURL } from "node:url";
import {
  MemoryStorageAdapter,
  OfflineStorageTransport,
  createReporter,
  serializeReport,
} from "../../packages/core/dist/src/index.js";

/**
 * Ejemplo desacoplado del patron PosSidecarTransport (project-pos Spec #7).
 * report-any no conoce ni importa project-pos; el consumidor implementa TransportAdapter.
 */
export class PosSidecarTransport {
  name = "pos-sidecar";

  constructor(sidecarUrl, fetchImpl = globalThis.fetch) {
    this.sidecarUrl = sidecarUrl;
    this.fetchImpl = fetchImpl;
  }

  async send(report, ctx) {
    const naming = ctx.serialization?.naming_convention ?? "snake_case";
    const payload = serializeReport(report, ctx.serialization);

    const res = await this.fetchImpl(`${this.sidecarUrl}/v1/incidents`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json; charset=utf-8",
        "X-Report-Any-Id": ctx.idempotency_key,
        "X-Report-Any-Fingerprint": report.error_fingerprint ?? "",
        "X-Report-Any-Naming": naming,
      },
      body: JSON.stringify(payload),
      signal: ctx.signal,
    });

    if (!res.ok) {
      return {
        ok: false,
        status_code: res.status,
        retryable: res.status === 408 || res.status === 429 || res.status >= 500,
        error_message: `Sidecar responded ${res.status}`,
      };
    }

    const body = await res.json();
    return {
      ok: true,
      status_code: res.status,
      retryable: false,
      ...(body.ticket_id
        ? {
            ticket_ref: {
              provider: "control-room",
              id: body.ticket_id,
              ...(body.ticket_url ? { url: body.ticket_url } : {}),
              status: "open",
            },
          }
        : {}),
    };
  }
}

function startMockSidecar() {
  return new Promise((resolve, reject) => {
    const server = createServer((req, res) => {
      if (req.method !== "POST" || req.url !== "/v1/incidents") {
        res.writeHead(404).end();
        return;
      }

      const chunks = [];
      req.on("data", (chunk) => chunks.push(chunk));
      req.on("end", () => {
        const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
        console.log("[sidecar] incident received:", {
          idempotency_key: req.headers["x-report-any-id"],
          fingerprint: req.headers["x-report-any-fingerprint"],
          naming: req.headers["x-report-any-naming"],
          category: body.category,
        });

        res.writeHead(201, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            ticket_id: "CR-142",
            ticket_url: "https://control-room.example.invalid/tickets/CR-142",
          }),
        );
      });
    });

    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (!address || typeof address === "string") {
        reject(new Error("Unexpected sidecar address"));
        return;
      }
      resolve({ server, sidecarUrl: `http://127.0.0.1:${address.port}` });
    });
  });
}

async function runDemo() {
  const { server, sidecarUrl } = await startMockSidecar();
  try {
    // En Tauri WebView se recomienda IndexedDbStorageAdapter({ dbName: "pos-report-queue" }).
    const transport = new OfflineStorageTransport({
      inner: new PosSidecarTransport(sidecarUrl),
      storage: new MemoryStorageAdapter(),
    });

    const reporter = createReporter({
      app: { name: "project-pos", version: "1.0.0", platform: "tauri" },
      serialization: { naming_convention: "snake_case", transform_custom_keys: false },
      privacy: {
        mode: "key-only",
        pseudonymization: { enabled: true, rotation_interval_days: "session" },
      },
      transport,
    });

    reporter.setStateFlag("profile", "pos-terminal");
    await reporter.setPseudonymousIds({ tenant_id: "store-01", device_id: "register-03" });
    await reporter.captureError(new Error("Printer offline during receipt job"), {
      target_key: "pos.print_receipt",
    });

    const submission = await reporter.submitReport({ category: "pos.hardware_failure" });
    console.log("[demo] linked ticket:", submission.report.ticket_ref);
  } finally {
    await new Promise((resolve) => server.close(() => resolve()));
  }
}

const isDirectRun =
  process.argv[1] !== undefined && pathToFileURL(process.argv[1]).href === import.meta.url;

if (isDirectRun) {
  await runDemo();
}
