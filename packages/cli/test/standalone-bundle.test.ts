import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { cp, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, it } from "node:test";
import { promisify } from "node:util";
import { CLI_DIST_DIR, SCHEMA_EXAMPLES_DIR, withTempDir } from "./test-helpers.js";

const execFileAsync = promisify(execFile);

describe("standalone CLI bundle (zero node_modules)", () => {
  it("runs inspect, audit SARIF, and MCP resources from isolated copied dist/ without node_modules", async () => {
    await withTempDir(async (isolatedDir) => {
      const distCopy = join(isolatedDir, "dist");
      await cp(CLI_DIST_DIR, distCopy, { recursive: true });

      const binPath = join(distCopy, "src", "bin.js");
      const binStat = await stat(binPath);
      assert.ok((binStat.mode & 0o111) !== 0, "dist/src/bin.js must be executable");

      // Run inspect from isolated bundle
      const inspectRes = await execFileAsync(
        process.execPath,
        [binPath, "inspect", join(SCHEMA_EXAMPLES_DIR, "valid-full.v1.json"), "--format", "json"],
        { cwd: isolatedDir },
      );
      const inspectJson = JSON.parse(inspectRes.stdout) as {
        valid: boolean;
        privacy_clean: boolean;
      };
      assert.equal(inspectJson.valid, true);
      assert.equal(inspectJson.privacy_clean, true);

      // Run audit --format sarif from isolated bundle
      await writeFile(
        join(isolatedDir, "page.html"),
        '<button data-ra-key="demo.ok">OK</button>',
      );
      const auditRes = await execFileAsync(
        process.execPath,
        [binPath, "audit", "--ui", isolatedDir, "--min-coverage", "100", "--format", "sarif"],
        { cwd: isolatedDir },
      );
      const sarif = JSON.parse(auditRes.stdout) as { version: string };
      assert.equal(sarif.version, "2.1.0");

      // Run MCP server from isolated bundle reading embedded assets
      const mcpOutput = await new Promise<string>((resolve, reject) => {
        const child = spawn(
          process.execPath,
          [binPath, "mcp", "--reports-dir", isolatedDir, "--project-dir", isolatedDir],
          { cwd: isolatedDir, stdio: ["pipe", "pipe", "pipe"] },
        );
        let stdout = "";
        let stderr = "";
        child.stdout.on("data", (chunk: Buffer) => {
          stdout += chunk.toString("utf8");
        });
        child.stderr.on("data", (chunk: Buffer) => {
          stderr += chunk.toString("utf8");
        });
        child.on("error", reject);
        child.on("close", (code) => {
          if (code !== 0) {
            reject(new Error(`standalone mcp exited ${code}: ${stderr}`));
            return;
          }
          resolve(stdout);
        });

        child.stdin.write(
          `${JSON.stringify({ jsonrpc: "2.0", id: 1, method: "resources/read", params: { uri: "report-any://schema/report.v1.json" } })}\n`,
        );
        child.stdin.write(
          `${JSON.stringify({ jsonrpc: "2.0", id: 2, method: "resources/read", params: { uri: "report-any://docs/privacy-model" } })}\n`,
        );
        child.stdin.write(
          `${JSON.stringify({ jsonrpc: "2.0", id: 3, method: "resources/read", params: { uri: "report-any://docs/integration-guide" } })}\n`,
        );
        child.stdin.end();
      });

      const responses = mcpOutput
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line) as { id: number; result: { contents: Array<{ text: string }> } });
      assert.equal(responses.length, 3);
      assert.ok(responses[0]?.result.contents[0]?.text.includes("draft/2020-12/schema"));
      assert.ok(responses[1]?.result.contents[0]?.text.includes("DefaultScrubberPlugin"));
      assert.ok(responses[2]?.result.contents[0]?.text.includes("Key-Only"));
    });
  });
});
