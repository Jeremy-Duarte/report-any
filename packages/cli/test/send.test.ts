import assert from "node:assert/strict";
import { createServer } from "node:http";
import { join } from "node:path";
import { describe, it } from "node:test";
import { signWebhookPayload, timingSafeEqualHex } from "@report-any/core";
import { runCli } from "../src/bin.js";
import {
  SCHEMA_EXAMPLES_DIR,
  createMemoryIo,
  loadExampleJson,
  withTempDir,
  writeJson,
} from "./test-helpers.js";

interface CapturedRequest {
  headers: Record<string, string | string[] | undefined>;
  rawBody: Buffer;
}

function startWebhookServer(requests: CapturedRequest[]): Promise<{
  endpoint: string;
  close: () => Promise<void>;
}> {
  return new Promise((resolve, reject) => {
    const server = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (chunk: Buffer) => chunks.push(chunk));
      req.on("end", () => {
        requests.push({
          headers: req.headers,
          rawBody: Buffer.concat(chunks),
        });
        res.writeHead(201, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            ticket_ref: {
              provider: "control-room",
              id: "CR-700",
              status: "open",
            },
          }),
        );
      });
    });
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      if (!addr || typeof addr === "string") {
        reject(new Error("Unexpected address"));
        return;
      }
      resolve({
        endpoint: `http://127.0.0.1:${addr.port}/v1/reports`,
        close: () => new Promise((done) => server.close(() => done())),
      });
    });
  });
}

describe("report-any send", () => {
  it("rejects plaintext --hmac-secret flags before touching the network", async () => {
    const requests: CapturedRequest[] = [];
    const srv = await startWebhookServer(requests);
    try {
      await withTempDir(async (dir) => {
        const filePath = join(SCHEMA_EXAMPLES_DIR, "valid-full.v1.json");

        const mem1 = createMemoryIo(dir);
        const code1 = await runCli(
          ["send", filePath, "--endpoint", srv.endpoint, "--hmac-secret", "super-secret"],
          mem1.io,
        );
        assert.equal(code1, 1);
        assert.ok(mem1.getStderr().includes("--hmac-secret-env"));

        const mem2 = createMemoryIo(dir);
        const code2 = await runCli(
          ["send", filePath, "--endpoint", srv.endpoint, "--hmac-secret=super-secret"],
          mem2.io,
        );
        assert.equal(code2, 1);
        assert.ok(mem2.getStderr().includes("--hmac-secret-env"));
        assert.equal(requests.length, 0);
      });
    } finally {
      await srv.close();
    }
  });

  it("sends snake_case and camelCase payloads signed with HMAC exclusively from env var", async () => {
    const requests: CapturedRequest[] = [];
    const srv = await startWebhookServer(requests);
    const secret = "ci-test-hmac-secret-from-env-only";

    try {
      await withTempDir(async (dir) => {
        const filePath = join(SCHEMA_EXAMPLES_DIR, "valid-full.v1.json");

        // Missing env var must fail with exit 1.
        const missingEnv = createMemoryIo(dir, {});
        const missingCode = await runCli(
          ["send", filePath, "--endpoint", srv.endpoint, "--hmac-secret-env", "RA_TEST_SECRET"],
          missingEnv.io,
        );
        assert.equal(missingCode, 1);
        assert.equal(requests.length, 0);

        // Send camelCase with valid env secret.
        const camelMem = createMemoryIo(dir, { RA_TEST_SECRET: secret });
        const camelCode = await runCli(
          [
            "send",
            filePath,
            "--endpoint",
            srv.endpoint,
            "--hmac-secret-env",
            "RA_TEST_SECRET",
            "--key-id",
            "key-m4",
            "--naming-convention",
            "camelCase",
            "--format",
            "json",
          ],
          camelMem.io,
        );
        assert.equal(camelCode, 0, camelMem.getStderr());
        assert.equal(requests.length, 1);

        const req1 = requests[0]!;
        assert.equal(req1.headers["x-report-any-naming"], "camelCase");
        assert.equal(req1.headers["x-report-any-key-id"], "key-m4");

        const reportId1 = String(req1.headers["x-report-any-id"]);
        const ts1 = Number(req1.headers["x-report-any-timestamp"]);
        const sig1 = String(req1.headers["x-report-any-signature"]);
        const expected1 = await signWebhookPayload(
          secret,
          ts1,
          reportId1,
          new Uint8Array(req1.rawBody),
        );
        assert.ok(sig1.startsWith("v1="));
        assert.equal(timingSafeEqualHex(sig1.slice(3), expected1.slice(3)), true);

        const body1 = JSON.parse(req1.rawBody.toString("utf8")) as Record<string, unknown>;
        assert.ok("reportId" in body1);
        assert.ok("errorFingerprint" in body1);
        assert.ok(!("report_id" in body1));
        const meta1 = body1.metadata as Record<string, unknown>;
        assert.equal(meta1.workflowStep, "confirmation");

        const outJson = JSON.parse(camelMem.getStdout()) as {
          ok: boolean;
          ticket_ref: { id: string };
        };
        assert.equal(outJson.ok, true);
        assert.equal(outJson.ticket_ref.id, "CR-700");

        // Re-scrubbing check before transport on report with embedded email in error message.
        const dirty = await loadExampleJson("valid-full.v1.json");
        (dirty.error as Record<string, unknown>).message = "Failed for alice@example.com";
        const dirtyPath = join(dir, "dirty-valid.json");
        await writeJson(dirtyPath, dirty);

        const snakeMem = createMemoryIo(dir, { RA_TEST_SECRET: secret });
        const snakeCode = await runCli(
          [
            "send",
            dirtyPath,
            "--endpoint",
            srv.endpoint,
            "--hmac-secret-env",
            "RA_TEST_SECRET",
            "--naming-convention",
            "snake_case",
          ],
          snakeMem.io,
        );
        assert.equal(snakeCode, 0, snakeMem.getStderr());
        assert.equal(requests.length, 2);

        const req2 = requests[1]!;
        const body2Text = req2.rawBody.toString("utf8");
        assert.ok(!body2Text.includes("alice@example.com"));
        assert.ok(body2Text.includes("[REDACTED:email]"));
        assert.equal(req2.headers["x-report-any-naming"], "snake_case");
      });
    } finally {
      await srv.close();
    }
  });
});
