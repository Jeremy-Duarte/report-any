import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, it } from "node:test";
import { promisify } from "node:util";
import { runCli } from "../src/bin.js";
import { createMemoryIo, withTempDir, writeJson } from "./test-helpers.js";

const execFileAsync = promisify(execFile);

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

  it("adapts install_command, setup path, and removes unused imports for npm React (F-13)", async () => {
    await withTempDir(async (dir) => {
      await mkdir(join(dir, "src"), { recursive: true });
      await writeFile(join(dir, "package-lock.json"), "{}");
      await writeJson(join(dir, "tsconfig.json"), { compilerOptions: {} });
      await writeJson(join(dir, "package.json"), {
        dependencies: { react: "^19.0.0", "react-dom": "^19.0.0" },
      });

      const mem = createMemoryIo(dir);
      const code = await runCli(["init", "--dir", dir, "--yes", "--format", "json"], mem.io);
      assert.equal(code, 0, mem.getStderr());
      const out = JSON.parse(mem.getStdout()) as {
        install_command: string;
        detected_stack: { package_manager: string; has_typescript: boolean };
        planned_files: Array<{ path: string }>;
        ui_snippet: string;
      };
      assert.equal(out.detected_stack.package_manager, "npm");
      assert.equal(out.detected_stack.has_typescript, true);
      assert.equal(out.install_command, "npm install @report-any/core @report-any/frame");
      assert.equal(out.planned_files[0]?.path, join(dir, "src", "report-any.setup.ts"));
      assert.ok(out.ui_snippet.includes("./report-any.setup.js"));

      const setupCode = await readFile(join(dir, "src", "report-any.setup.ts"), "utf8");
      assert.ok(setupCode.includes("ConsoleTransport"));
      assert.ok(!setupCode.includes("MemoryStorageAdapter"));
      assert.ok(!setupCode.includes("OfflineStorageTransport"));

      const ciCode = await readFile(join(dir, "report-any.ci-audit.yml"), "utf8");
      assert.ok(ciCode.includes("npm ci"));
      assert.ok(ciCode.includes("npx report-any audit --ui src"));
    });
  });

  it("generates Svelte UI snippet and IndexedDbStorageAdapter for bun Tauri+Svelte (F-13)", async () => {
    await withTempDir(async (dir) => {
      await mkdir(join(dir, "src"), { recursive: true });
      await mkdir(join(dir, "src-tauri"), { recursive: true });
      await writeFile(join(dir, "bun.lock"), "");
      await writeJson(join(dir, "tsconfig.json"), { compilerOptions: {} });
      await writeJson(join(dir, "src-tauri", "tauri.conf.json"), { productName: "demo" });
      await writeJson(join(dir, "package.json"), {
        dependencies: { "@tauri-apps/api": "^2.0.0", svelte: "^5.0.0" },
      });

      const mem = createMemoryIo(dir);
      const code = await runCli(["init", "--dir", dir, "--yes", "--format", "json"], mem.io);
      assert.equal(code, 0, mem.getStderr());
      const out = JSON.parse(mem.getStdout()) as {
        install_command: string;
        detected_stack: { primary_stack: string; ui_framework: string; package_manager: string };
        planned_files: Array<{ path: string }>;
        ui_snippet: string;
      };
      assert.equal(out.detected_stack.primary_stack, "tauri");
      assert.equal(out.detected_stack.ui_framework, "svelte");
      assert.equal(out.detected_stack.package_manager, "bun");
      assert.equal(out.install_command, "bun add @report-any/core @report-any/frame");
      assert.equal(out.planned_files[0]?.path, join(dir, "src", "report-any.setup.ts"));
      assert.ok(out.ui_snippet.includes("bind:this={frameEl}"));
      assert.ok(out.ui_snippet.includes("onMount"));
      assert.ok(!out.ui_snippet.includes("document.getElementById"));

      const setupCode = await readFile(join(dir, "src", "report-any.setup.ts"), "utf8");
      assert.ok(setupCode.includes("IndexedDbStorageAdapter"));
      assert.ok(!setupCode.includes("MemoryStorageAdapter"));
      assert.ok(!setupCode.includes("ConsoleTransport"));
      assert.ok(setupCode.includes('environment: { runtime: "tauri" }'));
    });
  });

  it("detects jsconfig.json SvelteKit as JS, writes valid .mjs under src/lib/, and matches $lib import (F-13)", async () => {
    await withTempDir(async (dir) => {
      await mkdir(join(dir, "src", "lib"), { recursive: true });
      await mkdir(join(dir, "src", "routes"), { recursive: true });
      await writeFile(join(dir, "pnpm-lock.yaml"), "");
      await writeJson(join(dir, "jsconfig.json"), { compilerOptions: {} });
      await writeJson(join(dir, "package.json"), {
        devDependencies: { "@sveltejs/kit": "^2.0.0", svelte: "^5.0.0", typescript: "^5.9.0" },
      });
      await writeFile(join(dir, "src", "routes", "+page.svelte"), "<button>Hi</button>");

      const mem = createMemoryIo(dir);
      const code = await runCli(["init", "--dir", dir, "--yes", "--format", "json"], mem.io);
      assert.equal(code, 0, mem.getStderr());
      const out = JSON.parse(mem.getStdout()) as {
        detected_stack: { has_typescript: boolean };
        planned_files: Array<{ path: string }>;
        ui_snippet: string;
      };
      assert.equal(out.detected_stack.has_typescript, false);
      const setupPath = join(dir, "src", "lib", "report-any.setup.mjs");
      assert.equal(out.planned_files[0]?.path, setupPath);
      assert.equal(existsSync(setupPath), true);
      assert.ok(out.ui_snippet.includes("<script>"));
      assert.ok(!out.ui_snippet.includes('lang="ts"'));
      assert.ok(!out.ui_snippet.includes("import type"));
      assert.ok(out.ui_snippet.includes("$lib/report-any.setup.mjs"));

      await execFileAsync(process.execPath, ["--check", setupPath]);
      const ciCode = await readFile(join(dir, "report-any.ci-audit.yml"), "utf8");
      assert.ok(ciCode.includes("--ui src"));
    });
  });

  it("generates syntax-valid pure JS .mjs and --ui . for Electron JS without src/ (F-13)", async () => {
    await withTempDir(async (dir) => {
      await writeFile(join(dir, "yarn.lock"), "");
      await writeJson(join(dir, "package.json"), {
        devDependencies: { electron: "^35.0.0" },
      });

      const mem = createMemoryIo(dir);
      const code = await runCli(["init", "--dir", dir, "--yes", "--format", "json"], mem.io);
      assert.equal(code, 0, mem.getStderr());
      const out = JSON.parse(mem.getStdout()) as {
        install_command: string;
        detected_stack: { has_typescript: boolean; package_manager: string };
        planned_files: Array<{ path: string }>;
        ui_snippet: string;
      };
      assert.equal(out.detected_stack.package_manager, "yarn");
      assert.equal(out.detected_stack.has_typescript, false);
      assert.equal(out.install_command, "yarn add @report-any/core @report-any/frame");
      const setupPath = join(dir, "report-any.setup.mjs");
      assert.equal(out.planned_files[0]?.path, setupPath);
      assert.ok(out.ui_snippet.includes("./report-any.setup.mjs"));

      const setupCode = await readFile(setupPath, "utf8");
      assert.ok(!setupCode.includes("import type"));
      assert.ok(!setupCode.includes("implements "));
      assert.ok(!setupCode.includes("readonly "));
      assert.ok(!setupCode.includes(" as "));
      assert.ok(!setupCode.includes("ConsoleTransport"));
      assert.ok(setupCode.includes('environment: { runtime: "electron" }'));

      await execFileAsync(process.execPath, ["--check", setupPath]);
      const ciCode = await readFile(join(dir, "report-any.ci-audit.yml"), "utf8");
      assert.ok(ciCode.includes("yarn report-any audit --ui ."));
    });
  });

  it("generates syntax-valid pure JS .mjs with IndexedDbStorageAdapter for Tauri+Svelte JS (F-13)", async () => {
    await withTempDir(async (dir) => {
      await mkdir(join(dir, "src"), { recursive: true });
      await mkdir(join(dir, "src-tauri"), { recursive: true });
      await writeJson(join(dir, "jsconfig.json"), { compilerOptions: {} });
      await writeJson(join(dir, "src-tauri", "tauri.conf.json"), { productName: "demo" });
      await writeJson(join(dir, "package.json"), {
        dependencies: { "@tauri-apps/api": "^2.0.0", svelte: "^5.0.0" },
        devDependencies: { typescript: "^5.9.0" },
      });

      const mem = createMemoryIo(dir);
      const code = await runCli(["init", "--dir", dir, "--yes", "--format", "json"], mem.io);
      assert.equal(code, 0, mem.getStderr());
      const out = JSON.parse(mem.getStdout()) as {
        detected_stack: { has_typescript: boolean };
        ui_snippet: string;
      };
      assert.equal(out.detected_stack.has_typescript, false);
      assert.ok(out.ui_snippet.includes("./report-any.setup.mjs"));
      assert.ok(out.ui_snippet.includes("bind:this={frameEl}"));

      const setupPath = join(dir, "src", "report-any.setup.mjs");
      const setupCode = await readFile(setupPath, "utf8");
      assert.ok(setupCode.includes("IndexedDbStorageAdapter"));
      await execFileAsync(process.execPath, ["--check", setupPath]);
    });
  });
});
