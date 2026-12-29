import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { cp, mkdir, readFile, readdir, stat, symlink, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { describe, it } from "node:test";
import { promisify } from "node:util";
import { gunzipSync } from "node:zlib";
import { CLI_DIST_DIR, REPO_ROOT, SCHEMA_EXAMPLES_DIR, withTempDir } from "./test-helpers.js";

const execFileAsync = promisify(execFile);

function readTarString(header: Buffer, start: number, length: number): string {
  const slice = header.subarray(start, start + length);
  const zeroIdx = slice.indexOf(0);
  const end = zeroIdx === -1 ? slice.length : zeroIdx;
  return slice.subarray(0, end).toString("utf8");
}

function parsePaxPath(data: Buffer): string | null {
  const text = data.toString("utf8");
  let offset = 0;
  while (offset < text.length) {
    const spaceIdx = text.indexOf(" ", offset);
    if (spaceIdx === -1) break;
    const len = Number.parseInt(text.slice(offset, spaceIdx), 10);
    if (!Number.isFinite(len) || len <= 0) break;
    const record = text.slice(spaceIdx + 1, offset + len - 1);
    if (record.startsWith("path=")) {
      return record.slice("path=".length);
    }
    offset += len;
  }
  return null;
}

async function listTarGzEntries(tgzPath: string): Promise<string[]> {
  const tarBuf = gunzipSync(await readFile(tgzPath));
  const entries: string[] = [];
  let offset = 0;
  let pendingLongName: string | null = null;
  let pendingPaxPath: string | null = null;

  while (offset + 512 <= tarBuf.length) {
    const header = tarBuf.subarray(offset, offset + 512);
    if (header.every((byte) => byte === 0)) {
      break;
    }

    const rawName = readTarString(header, 0, 100);
    const sizeText = readTarString(header, 124, 12).trim();
    const size = sizeText.length > 0 ? Number.parseInt(sizeText, 8) : 0;
    const typeFlag = readTarString(header, 156, 1);
    const prefix = readTarString(header, 345, 155);
    const dataStart = offset + 512;
    const dataEnd = dataStart + size;
    const paddedSize = Math.ceil(size / 512) * 512;

    if (typeFlag === "L") {
      pendingLongName = tarBuf.subarray(dataStart, dataEnd).toString("utf8").replace(/\0+$/, "");
    } else if (typeFlag === "x") {
      pendingPaxPath = parsePaxPath(tarBuf.subarray(dataStart, dataEnd));
    } else {
      const fullName =
        pendingPaxPath ?? pendingLongName ?? (prefix.length > 0 ? `${prefix}/${rawName}` : rawName);
      pendingLongName = null;
      pendingPaxPath = null;
      if (typeFlag !== "5" && fullName.length > 0) {
        entries.push(fullName.replace(/^\.\//, "").replace(/^package\//, ""));
      }
    }

    offset = dataStart + paddedSize;
  }

  return entries;
}

function collectPackageTargets(pkg: {
  exports?: Record<string, string | Record<string, string>>;
  bin?: string | Record<string, string>;
}): string[] {
  const targets: string[] = [];
  if (pkg.exports) {
    for (const val of Object.values(pkg.exports)) {
      if (typeof val === "string") {
        targets.push(val.replace(/^\.\//, ""));
      } else if (val && typeof val === "object") {
        for (const subVal of Object.values(val)) {
          if (typeof subVal === "string") {
            targets.push(subVal.replace(/^\.\//, ""));
          }
        }
      }
    }
  }
  if (typeof pkg.bin === "string") {
    targets.push(pkg.bin.replace(/^\.\//, ""));
  } else if (pkg.bin && typeof pkg.bin === "object") {
    for (const val of Object.values(pkg.bin)) {
      if (typeof val === "string") {
        targets.push(val.replace(/^\.\//, ""));
      }
    }
  }
  return Array.from(new Set(targets));
}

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

  it("loads @report-any/core and @report-any/frame from ESM and real CommonJS under Node 26 (F-09)", async () => {
    const coreEsm = await import("@report-any/core");
    assert.equal(typeof coreEsm.createReporter, "function");
    assert.equal(typeof coreEsm.DefaultScrubberPlugin, "function");

    const req = createRequire(import.meta.url);
    const coreCjs = req("@report-any/core") as typeof coreEsm;
    assert.equal(typeof coreCjs.createReporter, "function");
    assert.equal(typeof coreCjs.DefaultScrubberPlugin, "function");

    await withTempDir(async (tempDir) => {
      const scopeDir = join(tempDir, "node_modules", "@report-any");
      await mkdir(scopeDir, { recursive: true });
      await symlink(join(REPO_ROOT, "packages", "core"), join(scopeDir, "core"));
      await symlink(join(REPO_ROOT, "packages", "frame"), join(scopeDir, "frame"));

      const cjsCheck = join(tempDir, "check.cjs");
      await writeFile(
        cjsCheck,
        [
          'const assert = require("node:assert/strict");',
          'const core = require("@report-any/core");',
          'const frame = require("@report-any/frame");',
          'const frameReg = require("@report-any/frame/register");',
          'assert.equal(typeof core.createReporter, "function");',
          'assert.equal(typeof core.DefaultScrubberPlugin, "function");',
          'assert.equal(typeof frame.FrameController, "function");',
          'assert.equal(typeof frame.defineReportAnyFrame, "function");',
          'assert.equal(typeof frameReg.defineReportAnyFrame, "function");',
          'console.log("CJS OK");',
        ].join("\n"),
        "utf8",
      );

      const esmCheck = join(tempDir, "check.mjs");
      await writeFile(
        esmCheck,
        [
          'import assert from "node:assert/strict";',
          'import * as core from "@report-any/core";',
          'import * as frame from "@report-any/frame";',
          'import * as frameReg from "@report-any/frame/register";',
          'assert.equal(typeof core.createReporter, "function");',
          'assert.equal(typeof core.DefaultScrubberPlugin, "function");',
          'assert.equal(typeof frame.FrameController, "function");',
          'assert.equal(typeof frame.defineReportAnyFrame, "function");',
          'assert.equal(typeof frameReg.defineReportAnyFrame, "function");',
          'console.log("ESM OK");',
        ].join("\n"),
        "utf8",
      );

      const cjsRes = await execFileAsync(process.execPath, [cjsCheck], { cwd: tempDir });
      assert.equal(cjsRes.stdout.trim(), "CJS OK");

      const esmRes = await execFileAsync(process.execPath, [esmCheck], { cwd: tempDir });
      assert.equal(esmRes.stdout.trim(), "ESM OK");
    });
  });

  it("packs clean tarballs for core, frame, and cli without dist/test, tsbuildinfo, or maps (F-11)", async () => {
    const nodeBinDir = dirname(process.execPath);
    const siblingPnpm = join(nodeBinDir, "pnpm");
    const pnpmBin = existsSync(siblingPnpm) ? siblingPnpm : "pnpm";
    const env = { ...process.env, PATH: `${nodeBinDir}:${process.env.PATH ?? ""}` };

    await withTempDir(async (packRoot) => {
      for (const pkgName of ["core", "frame", "cli"] as const) {
        const pkgDir = join(REPO_ROOT, "packages", pkgName);
        const packDir = join(packRoot, pkgName);
        await mkdir(packDir, { recursive: true });

        await execFileAsync(pnpmBin, ["pack", "--pack-destination", packDir], {
          cwd: pkgDir,
          env,
        });

        const tgzFiles = (await readdir(packDir)).filter((f) => f.endsWith(".tgz"));
        assert.equal(tgzFiles.length, 1, `Expected 1 tarball for ${pkgName}, got ${tgzFiles.length}`);

        const entries = await listTarGzEntries(join(packDir, tgzFiles[0]!));
        const entrySet = new Set(entries);

        const testEntries = entries.filter((e) => /(?:^|\/)dist\/test\//.test(e));
        const tsbuildinfoEntries = entries.filter((e) => e.endsWith(".tsbuildinfo"));
        const mapEntries = entries.filter((e) => e.endsWith(".map"));

        assert.deepEqual(testEntries, [], `${pkgName} tarball must not contain dist/test/`);
        assert.deepEqual(tsbuildinfoEntries, [], `${pkgName} tarball must not contain .tsbuildinfo`);
        assert.deepEqual(mapEntries, [], `${pkgName} tarball must not contain .map files`);

        const pkgJson = JSON.parse(await readFile(join(pkgDir, "package.json"), "utf8")) as {
          exports?: Record<string, string | Record<string, string>>;
          bin?: string | Record<string, string>;
        };
        for (const target of collectPackageTargets(pkgJson)) {
          assert.ok(entrySet.has(target), `${pkgName} tarball missing declared target: ${target}`);
        }

        if (pkgName === "cli") {
          for (const required of [
            "dist/src/bin.js",
            "dist/internal-core/index.js",
            "dist/assets/report.v1.json",
            "dist/assets/llms.txt",
            "dist/assets/docs/privacy-model.md",
            "dist/assets/docs/integration-guide.md",
          ]) {
            assert.ok(entrySet.has(required), `cli tarball missing required runtime file: ${required}`);
          }
        }
      }
    });
  });
});
