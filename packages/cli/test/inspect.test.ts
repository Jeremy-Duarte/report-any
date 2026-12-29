import assert from "node:assert/strict";
import { join } from "node:path";
import { describe, it } from "node:test";
import { serializeReport, type ReportV1 } from "@report-any/core";
import { runCli } from "../src/bin.js";
import {
  SCHEMA_EXAMPLES_DIR,
  createMemoryIo,
  loadExampleJson,
  withTempDir,
  writeJson,
} from "./test-helpers.js";

describe("report-any inspect", () => {
  it("returns exit 0 for valid snake_case and camelCase reports", async () => {
    await withTempDir(async (dir) => {
      const fullSnakePath = join(SCHEMA_EXAMPLES_DIR, "valid-full.v1.json");
      const memSnake = createMemoryIo(dir);
      const codeSnake = await runCli(["inspect", fullSnakePath, "--format", "json"], memSnake.io);
      assert.equal(codeSnake, 0, memSnake.getStderr());
      const outSnake = JSON.parse(memSnake.getStdout()) as {
        valid: boolean;
        privacy_clean: boolean;
        summary: {
          report_id: string;
          error_fingerprint: string;
          ticket_ref: { id: string };
        };
      };
      assert.equal(outSnake.valid, true);
      assert.equal(outSnake.privacy_clean, true);
      assert.equal(outSnake.summary.ticket_ref.id, "Jeremy-Duarte/report-any#1");

      const fullExample = (await loadExampleJson("valid-full.v1.json")) as unknown as ReportV1;
      const camelPayload = serializeReport(fullExample, {
        naming_convention: "camelCase",
        transform_custom_keys: false,
      });
      const camelPath = join(dir, "valid-camel.json");
      await writeJson(camelPath, camelPayload);

      const memCamel = createMemoryIo(dir);
      const codeCamel = await runCli(["inspect", camelPath, "--format", "json"], memCamel.io);
      assert.equal(codeCamel, 0, memCamel.getStderr());
      const outCamel = JSON.parse(memCamel.getStdout()) as {
        valid: boolean;
        privacy_clean: boolean;
        summary: { report_id: string };
      };
      assert.equal(outCamel.valid, true);
      assert.equal(outCamel.privacy_clean, true);
      assert.equal(outCamel.summary.report_id, fullExample.report_id);
    });
  });

  it("returns exit 2 for privacy leaks without printing leaked secret values", async () => {
    await withTempDir(async (dir) => {
      const leakPath = join(SCHEMA_EXAMPLES_DIR, "invalid-pii-leak.v1.json");
      const mem = createMemoryIo(dir);
      const code = await runCli(["inspect", leakPath, "--format", "json"], mem.io);
      assert.equal(code, 2);
      const stdout = mem.getStdout();
      assert.ok(!stdout.includes("s3cr3t-password"));
      assert.ok(!stdout.includes("leaked-password"));
      assert.ok(!stdout.includes("alice@example.com"));
      const out = JSON.parse(stdout) as { privacy_clean: boolean; exit_code: number };
      assert.equal(out.privacy_clean, false);
      assert.equal(out.exit_code, 2);
    });
  });

  it("returns exit 1 for non-privacy schema errors and missing files", async () => {
    await withTempDir(async (dir) => {
      const missingMem = createMemoryIo(dir);
      const missingCode = await runCli(["inspect", join(dir, "missing.json")], missingMem.io);
      assert.equal(missingCode, 1);

      const badSchema = await loadExampleJson("valid-minimal.v1.json");
      badSchema.schema_version = "9.9";
      const badPath = join(dir, "bad-schema.json");
      await writeJson(badPath, badSchema);

      const badMem = createMemoryIo(dir);
      const badCode = await runCli(["inspect", badPath], badMem.io);
      assert.equal(badCode, 1);
    });
  });
});
