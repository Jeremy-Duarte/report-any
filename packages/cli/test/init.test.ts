import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, it } from "node:test";
import { runCli } from "../src/bin.js";
import { createMemoryIo, withTempDir, writeJson } from "./test-helpers.js";

describe("report-any init", () => {
  it("detects svelte, react, vue, angular, vanilla-html, electron, tauri, and node stacks", async () => {
    const cases: Array<{
      name: string;
      expected: string;
      setup: (dir: string) => Promise<void>;
    }> = [
      {
        name: "svelte",
        expected: "svelte",
        setup: async (dir) => {
          await writeJson(join(dir, "package.json"), {
            packageManager: "pnpm@10.33.0",
            devDependencies: { svelte: "^5.0.0", typescript: "^5.9.0" },
          });
        },
      },
      {
        name: "react",
        expected: "react",
        setup: async (dir) => {
          await writeJson(join(dir, "package.json"), {
            dependencies: { react: "^19.0.0", "react-dom": "^19.0.0" },
          });
        },
      },
      {
        name: "vue",
        expected: "vue",
        setup: async (dir) => {
          await writeJson(join(dir, "package.json"), {
            dependencies: { vue: "^3.5.0" },
          });
        },
      },
      {
        name: "angular",
        expected: "angular",
        setup: async (dir) => {
          await writeJson(join(dir, "angular.json"), { version: 1 });
        },
      },
      {
        name: "vanilla-html",
        expected: "vanilla-html",
        setup: async (dir) => {
          await writeFile(join(dir, "index.html"), "<!doctype html><html><body></body></html>");
        },
      },
      {
        name: "electron",
        expected: "electron",
        setup: async (dir) => {
          await writeJson(join(dir, "package.json"), {
            devDependencies: { electron: "^35.0.0" },
          });
        },
      },
      {
        name: "tauri",
        expected: "tauri",
        setup: async (dir) => {
          await mkdir(join(dir, "src-tauri"), { recursive: true });
          await writeJson(join(dir, "src-tauri", "tauri.conf.json"), { productName: "demo" });
        },
      },
      {
        name: "node",
        expected: "node",
        setup: async (dir) => {
          await writeJson(join(dir, "package.json"), {
            name: "api-service",
            type: "module",
          });
        },
      },
    ];

    for (const tc of cases) {
      await withTempDir(async (dir) => {
        await tc.setup(dir);
        const mem = createMemoryIo(dir);
        const code = await runCli(["init", "--dir", dir, "--dry-run", "--format", "json"], mem.io);
        assert.equal(code, 0, `stack ${tc.name} stderr=${mem.getStderr()}`);
        const parsed = JSON.parse(mem.getStdout()) as {
          dry_run: boolean;
          detected_stack: { primary_stack: string };
          privacy_mode: string;
          written_files: string[];
          ui_snippet: string | null;
        };
        assert.equal(parsed.dry_run, true);
        assert.equal(parsed.detected_stack.primary_stack, tc.expected);
        assert.equal(parsed.privacy_mode, "key-only");
        assert.deepEqual(parsed.written_files, []);
        assert.equal(existsSync(join(dir, "report-any.setup.ts")), false);
        assert.equal(existsSync(join(dir, "report-any.setup.mjs")), false);
        assert.equal(existsSync(join(dir, "report-any.ci-audit.yml")), false);
        if (parsed.ui_snippet !== null) {
          assert.ok(!parsed.ui_snippet.includes("allow-sanitized-note"));
          assert.ok(!parsed.ui_snippet.includes("<textarea"));
        }
      });
    }
  });

  it("writes Key-Only setup and CI audit snippet without free text when not dry-run", async () => {
    await withTempDir(async (dir) => {
      await writeJson(join(dir, "package.json"), {
        packageManager: "pnpm@10.33.0",
        devDependencies: { svelte: "^5.0.0", typescript: "^5.9.0" },
      });

      const mem = createMemoryIo(dir);
      const code = await runCli(["init", "--dir", dir, "--yes"], mem.io);
      assert.equal(code, 0, mem.getStderr());

      const setupPath = join(dir, "report-any.setup.ts");
      const ciPath = join(dir, "report-any.ci-audit.yml");
      assert.equal(existsSync(setupPath), true);
      assert.equal(existsSync(ciPath), true);

      const setupCode = await readFile(setupPath, "utf8");
      assert.ok(setupCode.includes('mode: "key-only"'));
      assert.ok(setupCode.includes('key_policy: "data-attr-only"'));
      assert.ok(setupCode.includes('unkeyed_behavior: "drop"'));
      assert.ok(!setupCode.includes("key-only-sanitized-note"));
      assert.ok(!setupCode.includes("allow-sanitized-note"));

      const ciCode = await readFile(ciPath, "utf8");
      assert.ok(ciCode.includes("report-any audit"));
    });
  });
});
