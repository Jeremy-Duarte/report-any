import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { Readable } from "node:stream";
import { fileURLToPath } from "node:url";
import type { CliIo } from "../src/args.js";

const TEST_DIR = dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = resolve(TEST_DIR, "..", "..", "..", "..");
export const SCHEMA_EXAMPLES_DIR = join(REPO_ROOT, "schema", "examples");
export const CLI_DIST_DIR = join(REPO_ROOT, "packages", "cli", "dist");
export const CLI_BIN_PATH = join(CLI_DIST_DIR, "src", "bin.js");

export async function withTempDir(fn: (dir: string) => Promise<void>): Promise<void> {
  const dir = await mkdtemp(join(tmpdir(), "report-any-cli-test-"));
  try {
    await fn(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

export function createMemoryIo(
  cwd: string,
  env: NodeJS.ProcessEnv = {},
): { io: CliIo; getStdout: () => string; getStderr: () => string } {
  let out = "";
  let err = "";
  return {
    io: {
      stdout: (text: string) => {
        out += text;
      },
      stderr: (text: string) => {
        err += text;
      },
      stdin: Readable.from([]),
      env,
      cwd,
    },
    getStdout: () => out,
    getStderr: () => err,
  };
}

export async function loadExampleJson(filename: string): Promise<Record<string, unknown>> {
  const content = await readFile(join(SCHEMA_EXAMPLES_DIR, filename), "utf8");
  return JSON.parse(content) as Record<string, unknown>;
}

export async function writeJson(filePath: string, data: unknown): Promise<void> {
  await writeFile(filePath, JSON.stringify(data, null, 2), "utf8");
}
