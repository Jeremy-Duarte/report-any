import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, it } from "node:test";
import { runCli } from "../src/bin.js";
import {
  SCHEMA_EXAMPLES_DIR,
  createMemoryIo,
  loadExampleJson,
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

  it("excludes boolean hidden inputs while keeping dynamic hidden bindings checked (F-12)", async () => {
    await withTempDir(async (dir) => {
      await writeFile(
        join(dir, "Hidden.svelte"),
        [
          '<input type="hidden" name="csrf" />',
          '<input type="text" hidden />',
          '<input type="text" hidden="" />',
          '<input type="text" hidden="hidden" />',
          '<button data-ra-key="form.save">Save</button>',
        ].join("\n"),
      );

      const mem = createMemoryIo(dir);
      const code = await runCli(
        ["audit", "--ui", dir, "--min-coverage", "100", "--format", "json"],
        mem.io,
      );
      assert.equal(code, 0, mem.getStdout() + mem.getStderr());
      const out = JSON.parse(mem.getStdout()) as {
        ui: { interactive_elements: number; covered_elements: number; coverage_pct: number };
      };
      assert.equal(out.ui.interactive_elements, 1);
      assert.equal(out.ui.covered_elements, 1);
      assert.equal(out.ui.coverage_pct, 100);
    });

    await withTempDir(async (dir) => {
      await writeFile(
        join(dir, "DynamicHidden.svelte"),
        '<input type="text" hidden={isHidden} />',
      );
      const mem = createMemoryIo(dir);
      const code = await runCli(
        ["audit", "--ui", dir, "--min-coverage", "100", "--format", "json"],
        mem.io,
      );
      assert.equal(code, 3);
      const out = JSON.parse(mem.getStdout()) as {
        ui: { interactive_elements: number; covered_elements: number };
      };
      assert.equal(out.ui.interactive_elements, 1);
      assert.equal(out.ui.covered_elements, 0);
    });
  });

  it("detects Vue event modifiers on non-native interactive elements (F-12)", async () => {
    await withTempDir(async (dir) => {
      await writeFile(
        join(dir, "Modifiers.vue"),
        [
          "<template>",
          '  <div @click.prevent="open">Open</div>',
          '  <span @click.stop="stopIt">Stop</span>',
          '  <CustomForm @submit.prevent="submit" />',
          '  <CustomField @input.lazy="update" />',
          '  <div v-on:click.prevent="legacy">Legacy</div>',
          '  <div @click.stop.prevent="covered" data-ra-key="card.open">Covered</div>',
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
        ui: { interactive_elements: number; covered_elements: number };
        findings: Array<{ rule_id: string; line: number }>;
      };
      assert.equal(out.ui.interactive_elements, 6);
      assert.equal(out.ui.covered_elements, 1);
      const missingLines = out.findings
        .filter((f) => f.rule_id === "missing-ra-key")
        .map((f) => f.line);
      assert.deepEqual(missingLines, [2, 3, 4, 5, 6]);
    });
  });

  it("scans Angular inline @Component templates with exact line numbers and ignores plain .ts files (F-12)", async () => {
    await withTempDir(async (dir) => {
      await writeFile(
        join(dir, "utils.ts"),
        [
          "export function formatTotal(value: number): string {",
          '  return `$${value.toFixed(2)}`;',
          "}",
        ].join("\n"),
      );
      await writeFile(
        join(dir, "panel.component.ts"),
        [
          'import { Component } from "@angular/core";',
          "@Component({",
          '  selector: "app-panel",',
          "  template: `",
          "    <button>Missing</button>",
          '    <div (click)="run()" data-ra-key="panel.run">OK</div>',
          "    <button [attr.data-ra-key]=\"dynamicKey\">Unsafe</button>",
          "  `,",
          "})",
          "export class PanelComponent {}",
        ].join("\n"),
      );

      const mem = createMemoryIo(dir);
      const code = await runCli(["audit", "--ui", dir, "--format", "json"], mem.io);
      assert.equal(code, 2);
      const out = JSON.parse(mem.getStdout()) as {
        ui: { files_scanned: number; interactive_elements: number; covered_elements: number };
        findings: Array<{ rule_id: string; file: string; line: number }>;
      };
      assert.equal(out.ui.files_scanned, 1);
      assert.equal(out.ui.interactive_elements, 3);
      assert.equal(out.ui.covered_elements, 1);

      const missing = out.findings.find((f) => f.rule_id === "missing-ra-key");
      const unsafe = out.findings.find((f) => f.rule_id === "unsafe-dynamic-ra-key");
      assert.equal(missing?.line, 5);
      assert.equal(unsafe?.line, 7);
    });
  });

  it("detects common interactive navigation wrappers when linked or clickable (F-12)", async () => {
    await withTempDir(async (dir) => {
      await writeFile(
        join(dir, "Nav.tsx"),
        [
          "export function Nav() {",
          "  return (",
          "    <nav>",
          '      <NavLink to="/home">Home</NavLink>',
          '      <RouterLink to="/orders" data-ra-key="nav.orders">Orders</RouterLink>',
          '      <NuxtLink to="/about">About</NuxtLink>',
          '      <AppLink href="/help">Help</AppLink>',
          '      <AppLink onClick={() => undefined}>Click</AppLink>',
          "      <NavLink>Decorative</NavLink>",
          "    </nav>",
          "  );",
          "}",
        ].join("\n"),
      );

      const mem = createMemoryIo(dir);
      const code = await runCli(
        ["audit", "--ui", dir, "--min-coverage", "80", "--format", "json"],
        mem.io,
      );
      assert.equal(code, 3);
      const out = JSON.parse(mem.getStdout()) as {
        ui: { interactive_elements: number; covered_elements: number };
        findings: Array<{ rule_id: string; line: number }>;
      };
      assert.equal(out.ui.interactive_elements, 5);
      assert.equal(out.ui.covered_elements, 1);
      const missingLines = out.findings
        .filter((f) => f.rule_id === "missing-ra-key")
        .map((f) => f.line);
      assert.deepEqual(missingLines, [4, 6, 7, 8]);
    });
  });

  it("detects dynamic Vanilla JS document.createElement controls and ignores plain .js helpers (F-12)", async () => {
    await withTempDir(async (dir) => {
      await writeFile(
        join(dir, "math.js"),
        "export const add = (a, b) => a + b;\n",
      );
      await writeFile(
        join(dir, "widget.mjs"),
        [
          'const missingBtn = document.createElement("button");',
          'missingBtn.textContent = "Go";',
          'const keyedBtn = document.createElement("button");',
          'keyedBtn.setAttribute("data-ra-key", "cart.add");',
          'const datasetInput = document.createElement("input");',
          'datasetInput.dataset.raKey = "cart.qty";',
          'const ignoredInput = document.createElement("input");',
          'ignoredInput.setAttribute("data-ra-ignore", "");',
          'const hiddenInput = document.createElement("input");',
          'hiddenInput.type = "hidden";',
          'const dynamicLink = document.createElement("a");',
          "dynamicLink.setAttribute(\"data-ra-key\", `row-${itemId}`);",
        ].join("\n"),
      );
      await writeFile(
        join(dir, "inline.html"),
        [
          "<html><body>",
          "<script>",
          '  const sel = document.createElement("select");',
          "  document.body.appendChild(sel);",
          "</script>",
          "</body></html>",
        ].join("\n"),
      );

      const mem = createMemoryIo(dir);
      const code = await runCli(["audit", "--ui", dir, "--format", "json"], mem.io);
      assert.equal(code, 2);
      const out = JSON.parse(mem.getStdout()) as {
        ui: {
          files_scanned: number;
          interactive_elements: number;
          covered_elements: number;
          ignored_elements: number;
        };
        findings: Array<{ rule_id: string; line: number; file: string }>;
      };
      assert.equal(out.ui.files_scanned, 2);
      assert.equal(out.ui.interactive_elements, 5);
      assert.equal(out.ui.covered_elements, 2);
      assert.equal(out.ui.ignored_elements, 1);

      const missingLines = out.findings
        .filter((f) => f.rule_id === "missing-ra-key")
        .map((f) => ({ line: f.line, endsWithWidget: f.file.endsWith("widget.mjs") }));
      assert.deepEqual(missingLines, [
        { line: 3, endsWithWidget: false },
        { line: 1, endsWithWidget: true },
      ]);
      const unsafe = out.findings.find((f) => f.rule_id === "unsafe-dynamic-ra-key");
      assert.equal(unsafe?.line, 11);
    });
  });

  it("fails closed by default on auxiliary JSON with diagnostic hint and supports opt-in repeatable --exclude (F-19)", async () => {
    await withTempDir(async (dir) => {
      await mkdir(join(dir, "sub"), { recursive: true });
      await mkdir(join(dir, "aux"), { recursive: true });

      const validReport = await loadExampleJson("valid-full.v1.json");
      await writeJson(join(dir, "valid.json"), validReport);
      await writeJson(join(dir, "run.meta.json"), { runner: "bench", duration_ms: 120 });
      await writeJson(join(dir, "sub", "extra.meta.json"), { note: "nested aux" });
      await writeJson(join(dir, "aux", "summary.json"), { ok: true });

      // 1. Default fail-closed: scans all 4 JSON files and emits schema-violation + non-report-json-hint.
      const defaultMem = createMemoryIo(dir);
      const defaultCode = await runCli(["audit", "--reports", dir, "--format", "json"], defaultMem.io);
      assert.equal(defaultCode, 2);
      const defaultOut = JSON.parse(defaultMem.getStdout()) as {
        reports_files_scanned: number;
        findings: Array<{ rule_id: string; severity: string; message: string }>;
      };
      assert.equal(defaultOut.reports_files_scanned, 4);
      assert.ok(defaultOut.findings.some((f) => f.rule_id === "schema-violation" && f.severity === "error"));
      const hint = defaultOut.findings.find((f) => f.rule_id === "non-report-json-hint");
      assert.ok(hint, "expected non-report-json-hint finding");
      assert.equal(hint.severity, "note");
      assert.ok(hint.message.includes("--exclude '*.meta.json'"));

      // 2. Opt-in repeatable --exclude excludes matching files including nested subdirs.
      const exclMem = createMemoryIo(dir);
      const exclCode = await runCli(
        ["audit", "--reports", dir, "--exclude", "*.meta.json", "--exclude", "aux/*.json", "--format", "json"],
        exclMem.io,
      );
      assert.equal(exclCode, 0, exclMem.getStdout() + exclMem.getStderr());
      const exclOut = JSON.parse(exclMem.getStdout()) as {
        reports_files_scanned: number;
        findings: Array<{ rule_id: string }>;
      };
      assert.equal(exclOut.reports_files_scanned, 1);
      assert.equal(exclOut.findings.length, 0);

      // 3. Non-excluded malformed report still fails closed with exit 2.
      await writeJson(join(dir, "broken.json"), { schema_version: "1.0", bad_field: true });
      const brokenMem = createMemoryIo(dir);
      const brokenCode = await runCli(
        ["audit", "--reports", dir, "--exclude", "*.meta.json", "--exclude", "aux/*.json", "--format", "json"],
        brokenMem.io,
      );
      assert.equal(brokenCode, 2);
      const brokenOut = JSON.parse(brokenMem.getStdout()) as {
        reports_files_scanned: number;
        findings: Array<{ rule_id: string; severity: string }>;
      };
      assert.equal(brokenOut.reports_files_scanned, 2);
      assert.ok(brokenOut.findings.some((f) => f.rule_id === "schema-violation" && f.severity === "error"));

      // 4. Empty --exclude pattern is rejected with exit 1.
      const emptyMem = createMemoryIo(dir);
      const emptyCode = await runCli(["audit", "--reports", dir, "--exclude", ""], emptyMem.io);
      assert.equal(emptyCode, 1);
    });
  });
});
