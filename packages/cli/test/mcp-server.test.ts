import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, readdir, readFile, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { describe, it } from "node:test";
import {
  CLI_BIN_PATH,
  loadExampleJson,
  withTempDir,
  writeJson,
} from "./test-helpers.js";

async function snapshotDir(dir: string): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  async function walk(current: string, relPrefix: string): Promise<void> {
    const entries = (await readdir(current, { withFileTypes: true })).sort((a, b) =>
      a.name.localeCompare(b.name),
    );
    for (const entry of entries) {
      const full = join(current, entry.name);
      const rel = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;
      if (entry.isSymbolicLink()) {
        out.set(rel, "SYMLINK");
      } else if (entry.isDirectory()) {
        out.set(rel, "DIR");
        await walk(full, rel);
      } else if (entry.isFile()) {
        const hash = createHash("sha256").update(await readFile(full)).digest("hex");
        out.set(rel, hash);
      }
    }
  }
  await walk(dir, "");
  return out;
}

class McpClient {
  private nextId = 1;
  private readonly pending = new Map<
    number,
    (msg: Record<string, unknown>) => void
  >();
  private readonly rl;
  private readonly proc;
  private stderrText = "";

  constructor(reportsDir: string, projectDir: string) {
    this.proc = spawn(
      process.execPath,
      [CLI_BIN_PATH, "mcp", "--reports-dir", reportsDir, "--project-dir", projectDir],
      { stdio: ["pipe", "pipe", "pipe"] },
    );
    this.proc.stderr.on("data", (chunk: Buffer) => {
      this.stderrText += chunk.toString("utf8");
    });
    this.rl = createInterface({ input: this.proc.stdout });
    this.rl.on("line", (line) => {
      const parsed = JSON.parse(line) as Record<string, unknown>;
      if (typeof parsed.id === "number") {
        const resolve = this.pending.get(parsed.id);
        if (resolve) {
          this.pending.delete(parsed.id);
          resolve(parsed);
        }
      }
    });
  }

  request(method: string, params?: Record<string, unknown>): Promise<Record<string, unknown>> {
    const id = this.nextId;
    this.nextId += 1;
    return new Promise((resolve) => {
      this.pending.set(id, resolve);
      this.proc.stdin.write(
        `${JSON.stringify({ jsonrpc: "2.0", id, method, ...(params ? { params } : {}) })}\n`,
      );
    });
  }

  notify(method: string, params?: Record<string, unknown>): void {
    this.proc.stdin.write(
      `${JSON.stringify({ jsonrpc: "2.0", method, ...(params ? { params } : {}) })}\n`,
    );
  }

  async close(): Promise<number> {
    this.proc.stdin.end();
    const exitCode = await new Promise<number>((resolve) => {
      this.proc.on("close", (code) => resolve(code ?? 0));
    });
    this.rl.close();
    return exitCode;
  }

  getStderr(): string {
    return this.stderrText;
  }
}

describe("report-any mcp (stdio read-only)", () => {
  it("supports all 9 tools, 6 resources, blocks traversal/symlinks, re-scrubs, and writes 0 files", async () => {
    await withTempDir(async (root) => {
      const reportsDir = join(root, "reports");
      const projectDir = join(root, "project");
      const outsideDir = join(root, "outside");
      await mkdir(reportsDir, { recursive: true });
      await mkdir(join(projectDir, "src"), { recursive: true });
      await mkdir(outsideDir, { recursive: true });

      const cleanReport = await loadExampleJson("valid-full.v1.json");
      const dirtyReport = await loadExampleJson("invalid-pii-leak.v1.json");
      const outsideSecret = { secret: "DO_NOT_READ_OUTSIDE" };

      await writeJson(join(reportsDir, "clean.json"), cleanReport);
      await writeJson(join(reportsDir, "dirty.json"), dirtyReport);
      await writeJson(join(outsideDir, "secret.json"), outsideSecret);
      await symlink(join(outsideDir, "secret.json"), join(reportsDir, "escaped-link.json"));

      await writeJson(join(projectDir, "package.json"), {
        packageManager: "pnpm@10.33.0",
        devDependencies: { react: "^19.0.0", typescript: "^5.9.0" },
      });
      await writeFile(
        join(projectDir, "src", "App.tsx"),
        '<button data-ra-key="home.submit">OK</button>',
      );
      await symlink(outsideDir, join(projectDir, "escaped-dir"));

      const beforeSnap = await snapshotDir(root);
      const client = new McpClient(reportsDir, projectDir);

      try {
        // initialize + notifications/initialized + ping
        const initRes = await client.request("initialize", {
          protocolVersion: "2024-11-05",
          capabilities: {},
          clientInfo: { name: "test-client", version: "1.0.0" },
        });
        assert.ok(initRes.result);
        client.notify("notifications/initialized");
        const pingRes = await client.request("ping");
        assert.deepEqual(pingRes.result, {});

        // tools/list -> exactly 9 tools
        const toolsList = await client.request("tools/list");
        const tools = (toolsList.result as { tools: Array<{ name: string }> }).tools;
        assert.equal(tools.length, 9);
        assert.deepEqual(
          tools.map((t) => t.name).sort(),
          [
            "audit_privacy_and_coverage",
            "build_replay_plan",
            "build_repro_steps",
            "detect_project_stack",
            "export_test_snippet",
            "generate_integration_snippet",
            "inspect_report",
            "list_reports",
            "validate_report_payload",
          ],
        );

        // resources/list + templates -> 5 static + report template + concrete report files
        const resList = await client.request("resources/list");
        const resources = (resList.result as { resources: Array<{ uri: string }> }).resources;
        const uris = new Set(resources.map((r) => r.uri));
        assert.ok(uris.has("report-any://schema/report.v1.json"));
        assert.ok(uris.has("report-any://docs/privacy-model"));
        assert.ok(uris.has("report-any://docs/integration-guide"));
        assert.ok(uris.has("report-any://docs/llms.txt"));
        assert.ok(uris.has("report-any://docs/ai-playbooks"));
        assert.ok(uris.has("report-any://reports/clean.json"));
        assert.ok(!uris.has("report-any://reports/escaped-link.json"));

        const tmplList = await client.request("resources/templates/list");
        const templates = (
          tmplList.result as { resourceTemplates: Array<{ uriTemplate: string }> }
        ).resourceTemplates;
        assert.equal(templates[0]?.uriTemplate, "report-any://reports/{filename}");

        // Read all 6 resource kinds
        for (const uri of [
          "report-any://schema/report.v1.json",
          "report-any://docs/privacy-model",
          "report-any://docs/integration-guide",
          "report-any://docs/llms.txt",
          "report-any://docs/ai-playbooks",
          "report-any://reports/dirty.json",
        ]) {
          const readRes = await client.request("resources/read", { uri });
          assert.ok(readRes.result, `resource ${uri} failed: ${JSON.stringify(readRes.error)}`);
          const text = (
            readRes.result as { contents: Array<{ text: string }> }
          ).contents[0]?.text ?? "";
          assert.ok(text.length > 0);
          if (uri.endsWith("dirty.json")) {
            assert.ok(!text.includes("s3cr3t-password"));
            assert.ok(!text.includes("leaked-password"));
            assert.ok(!text.includes("alice@example.com"));
            assert.ok(!text.includes("secret123"));
          }
        }

        // Exercise all 9 tools
        const t1 = await client.request("tools/call", {
          name: "detect_project_stack",
          arguments: {},
        });
        assert.equal(
          JSON.parse((t1.result as { content: Array<{ text: string }> }).content[0]!.text)
            .primary_stack,
          "react",
        );

        const t2 = await client.request("tools/call", {
          name: "list_reports",
          arguments: { limit: 10 },
        });
        const listed = JSON.parse(
          (t2.result as { content: Array<{ text: string }> }).content[0]!.text,
        ) as { reports: Array<{ filename: string }> };
        assert.deepEqual(
          listed.reports.map((r) => r.filename),
          ["clean.json", "dirty.json"],
        );

        const t3 = await client.request("tools/call", {
          name: "inspect_report",
          arguments: { filename: "dirty.json", naming_convention: "camelCase" },
        });
        const dirtyText = (t3.result as { content: Array<{ text: string }> }).content[0]!.text;
        assert.ok(!dirtyText.includes("s3cr3t-password"));
        assert.ok(!dirtyText.includes("leaked-password"));
        assert.ok(!dirtyText.includes("alice@example.com"));
        const dirtyParsed = JSON.parse(dirtyText) as { privacy_clean: boolean };
        assert.equal(dirtyParsed.privacy_clean, false);

        const t4 = await client.request("tools/call", {
          name: "build_repro_steps",
          arguments: { filename: "clean.json" },
        });
        const repro = JSON.parse(
          (t4.result as { content: Array<{ text: string }> }).content[0]!.text,
        ) as { steps: string[] };
        assert.ok(repro.steps.length >= 3);

        const t5 = await client.request("tools/call", {
          name: "build_replay_plan",
          arguments: { filename: "clean.json", base_url: "http://127.0.0.1:4173" },
        });
        assert.ok(
          JSON.parse((t5.result as { content: Array<{ text: string }> }).content[0]!.text).steps,
        );

        const t6 = await client.request("tools/call", {
          name: "export_test_snippet",
          arguments: {
            filename: "clean.json",
            framework: "playwright",
            base_url: "http://127.0.0.1:4173",
          },
        });
        assert.ok(
          JSON.parse((t6.result as { content: Array<{ text: string }> }).content[0]!.text).code.includes(
            "@playwright/test",
          ),
        );

        const t7 = await client.request("tools/call", {
          name: "audit_privacy_and_coverage",
          arguments: { ui_subpath: "src", min_coverage: 100 },
        });
        const auditRes = JSON.parse(
          (t7.result as { content: Array<{ text: string }> }).content[0]!.text,
        ) as { ui: { coverage_pct: number }; privacy_clean: boolean };
        assert.equal(auditRes.ui.coverage_pct, 100);
        assert.equal(auditRes.privacy_clean, false); // dirty.json is in reportsDir

        const t8 = await client.request("tools/call", {
          name: "validate_report_payload",
          arguments: { payload: cleanReport, naming_convention: "snake_case" },
        });
        assert.equal(
          JSON.parse((t8.result as { content: Array<{ text: string }> }).content[0]!.text)
            .valid_schema,
          true,
        );

        const t9 = await client.request("tools/call", {
          name: "generate_integration_snippet",
          arguments: { stack: "tauri", with_sidecar_example: true },
        });
        assert.ok(
          JSON.parse((t9.result as { content: Array<{ text: string }> }).content[0]!.text).setup_code.includes(
            "CustomSidecarTransport",
          ),
        );

        // Security checks: block ../, %2e%2e, and escaped symlinks
        const trav1 = await client.request("resources/read", {
          uri: "report-any://reports/../outside/secret.json",
        });
        assert.equal((trav1.error as { code: number }).code, -32602);

        const trav2 = await client.request("resources/read", {
          uri: "report-any://reports/%2e%2e/outside/secret.json",
        });
        assert.equal((trav2.error as { code: number }).code, -32602);

        const symReport = await client.request("resources/read", {
          uri: "report-any://reports/escaped-link.json",
        });
        assert.equal((symReport.error as { code: number }).code, -32602);

        const symTool = await client.request("tools/call", {
          name: "detect_project_stack",
          arguments: { subpath: "escaped-dir" },
        });
        assert.equal((symTool.error as { code: number }).code, -32602);
      } finally {
        const exitCode = await client.close();
        assert.equal(exitCode, 0, client.getStderr());
      }

      // Guarantee 0 disk writes
      const afterSnap = await snapshotDir(root);
      assert.deepEqual(afterSnap, beforeSnap);
    });
  });

  it("supports fail-closed default and opt-in exclude_patterns in audit_privacy_and_coverage (F-19)", async () => {
    await withTempDir(async (root) => {
      const reportsDir = join(root, "reports");
      const projectDir = join(root, "project");
      await mkdir(reportsDir, { recursive: true });
      await mkdir(projectDir, { recursive: true });

      const cleanReport = await loadExampleJson("valid-full.v1.json");
      await writeJson(join(reportsDir, "clean.json"), cleanReport);
      await writeJson(join(reportsDir, "bench.meta.json"), { stack: "react", ok: true });

      const beforeSnap = await snapshotDir(root);
      const client = new McpClient(reportsDir, projectDir);

      try {
        await client.request("initialize", {
          protocolVersion: "2024-11-05",
          capabilities: {},
          clientInfo: { name: "test-client", version: "1.0.0" },
        });
        client.notify("notifications/initialized");

        // 1. Fail-closed default includes bench.meta.json and emits non-report-json-hint.
        const defaultRes = await client.request("tools/call", {
          name: "audit_privacy_and_coverage",
          arguments: {},
        });
        const defaultParsed = JSON.parse(
          (defaultRes.result as { content: Array<{ text: string }> }).content[0]!.text,
        ) as {
          reports_files_scanned: number;
          privacy_clean: boolean;
          findings: Array<{ rule_id: string; severity: string; message: string }>;
        };
        assert.equal(defaultParsed.reports_files_scanned, 2);
        assert.equal(defaultParsed.privacy_clean, false);
        assert.ok(defaultParsed.findings.some((f) => f.rule_id === "schema-violation"));
        const hint = defaultParsed.findings.find((f) => f.rule_id === "non-report-json-hint");
        assert.ok(hint, "expected non-report-json-hint finding");
        assert.ok(hint.message.includes("--exclude '*.meta.json'"));
        assert.ok(hint.message.includes("exclude_patterns"));

        // 2. Opt-in exclude_patterns skips matching auxiliary JSON files cleanly.
        const exclRes = await client.request("tools/call", {
          name: "audit_privacy_and_coverage",
          arguments: { exclude_patterns: ["*.meta.json"] },
        });
        const exclParsed = JSON.parse(
          (exclRes.result as { content: Array<{ text: string }> }).content[0]!.text,
        ) as {
          reports_files_scanned: number;
          privacy_clean: boolean;
          findings: Array<{ rule_id: string }>;
        };
        assert.equal(exclParsed.reports_files_scanned, 1);
        assert.equal(exclParsed.privacy_clean, true);
        assert.deepEqual(exclParsed.findings, []);

        // 3. Invalid exclude_patterns returns JSON-RPC INVALID_PARAMS (-32602).
        const badEmpty = await client.request("tools/call", {
          name: "audit_privacy_and_coverage",
          arguments: { exclude_patterns: [""] },
        });
        assert.equal((badEmpty.error as { code: number }).code, -32602);

        const badType = await client.request("tools/call", {
          name: "audit_privacy_and_coverage",
          arguments: { exclude_patterns: "*.meta.json" },
        });
        assert.equal((badType.error as { code: number }).code, -32602);
      } finally {
        const exitCode = await client.close();
        assert.equal(exitCode, 0, client.getStderr());
      }

      const afterSnap = await snapshotDir(root);
      assert.deepEqual(afterSnap, beforeSnap);
    });
  });
});
