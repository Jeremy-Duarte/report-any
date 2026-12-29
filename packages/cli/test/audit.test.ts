import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, it } from "node:test";
import { runCli } from "../src/bin.js";
import {
  SCHEMA_EXAMPLES_DIR,
  createMemoryIo,
  withTempDir,
  writeJson,
} from "./test-helpers.js";

describe("report-any audit", () => {
  it("returns exit 0 when reports and UI coverage meet threshold", async () => {
    await withTempDir(async (dir) => {
      await writeFile(
        join(dir, "page.html"),
        [
          '<button data-ra-key="checkout.pay_submit">Pay</button>',
          '<input type="text" name="allowed_field" />',
          '<input type="password" data-ra-ignore />',
        ].join("\n"),
      );
      const allowlistPath = join(dir, "allowlist.json");
      await writeJson(allowlistPath, { allowed_keys: ["allowed_field"] });

      const mem = createMemoryIo(dir);
      const code = await runCli(
        [
          "audit",
          "--reports",
          join(SCHEMA_EXAMPLES_DIR, "valid-full.v1.json"),
          "--ui",
          dir,
          "--allowlist",
          allowlistPath,
          "--min-coverage",
          "100",
          "--format",
          "json",
        ],
        mem.io,
      );
      assert.equal(code, 0, mem.getStdout() + mem.getStderr());
      const out = JSON.parse(mem.getStdout()) as {
        exit_code: number;
        ui: { coverage_pct: number; ignored_elements: number };
      };
      assert.equal(out.exit_code, 0);
      assert.equal(out.ui.coverage_pct, 100);
      assert.equal(out.ui.ignored_elements, 1);
    });
  });

  it("returns exit 2 and valid SARIF v2.1.0 for PII leak and unsafe dynamic data-ra-key", async () => {
    await withTempDir(async (dir) => {
      await writeFile(
        join(dir, "Unsafe.tsx"),
        [
          "export function Unsafe({ userEmail }: { userEmail: string }) {",
          "  return (",
          "    <div>",
          "      <button data-ra-key={`item-${userEmail}`} onClick={() => undefined}>Open</button>",
          '      <a href="/x" data-ra-key="INVALID KEY">Bad</a>',
          "    </div>",
          "  );",
          "}",
        ].join("\n"),
      );

      const mem = createMemoryIo(dir);
      const code = await runCli(
        [
          "audit",
          "--reports",
          join(SCHEMA_EXAMPLES_DIR, "invalid-pii-leak.v1.json"),
          "--ui",
          dir,
          "--format",
          "sarif",
        ],
        mem.io,
      );
      assert.equal(code, 2);

      const sarifRaw = mem.getStdout();
      assert.ok(!sarifRaw.includes("leaked-password"));
      assert.ok(!sarifRaw.includes("alice@example.com"));

      const sarif = JSON.parse(sarifRaw) as {
        $schema: string;
        version: string;
        runs: Array<{
          tool: { driver: { name: string } };
          results: Array<{ ruleId: string; level: string }>;
        }>;
      };
      assert.equal(sarif.version, "2.1.0");
      assert.equal(sarif.$schema, "https://json.schemastore.org/sarif-2.1.0.json");
      assert.equal(sarif.runs.length, 1);
      assert.equal(sarif.runs[0]?.tool.driver.name, "report-any");
      const ruleIds = new Set(sarif.runs[0]?.results.map((r) => r.ruleId) ?? []);
      assert.ok(ruleIds.has("privacy-leak"));
      assert.ok(ruleIds.has("unsafe-dynamic-ra-key"));
      assert.ok(ruleIds.has("invalid-ra-key"));
    });
  });

  it("returns exit 3 when UI coverage is below --min-coverage without privacy violations", async () => {
    await withTempDir(async (dir) => {
      await writeFile(
        join(dir, "View.vue"),
        [
          "<template>",
          '  <button data-ra-key="orders.save_btn">Save</button>',
          "  <button>Unkeyed</button>",
          "</template>",
        ].join("\n"),
      );

      const mem = createMemoryIo(dir);
      const code = await runCli(
        ["audit", "--ui", dir, "--min-coverage", "80", "--format", "json"],
        mem.io,
      );
      assert.equal(code, 3);
      const out = JSON.parse(mem.getStdout()) as {
        exit_code: number;
        ui: { coverage_pct: number; covered_elements: number; interactive_elements: number };
      };
      assert.equal(out.exit_code, 3);
      assert.equal(out.ui.covered_elements, 1);
      assert.equal(out.ui.interactive_elements, 2);
      assert.equal(out.ui.coverage_pct, 50);
    });
  });
});
