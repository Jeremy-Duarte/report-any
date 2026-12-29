import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const MODULE_DIR = dirname(fileURLToPath(import.meta.url));

export type EmbeddedAssetKey =
  | "schema"
  | "privacy-model"
  | "architecture"
  | "integration-guide"
  | "llms"
  | "mcp-setup"
  | "playbook-integration"
  | "playbook-triage-and-repro";

const ASSET_RELATIVE_PATHS: Readonly<Record<EmbeddedAssetKey, readonly string[]>> = {
  schema: ["report.v1.json"],
  "privacy-model": ["docs", "privacy-model.md"],
  architecture: ["docs", "architecture.md"],
  "integration-guide": ["docs", "integration-guide.md"],
  llms: ["llms.txt"],
  "mcp-setup": ["docs", "mcp-setup.md"],
  "playbook-integration": ["docs", "playbook-integration.md"],
  "playbook-triage-and-repro": ["docs", "playbook-triage-and-repro.md"],
};

const REPO_FALLBACK_PATHS: Readonly<Record<EmbeddedAssetKey, readonly string[]>> = {
  schema: ["schema", "report.v1.json"],
  "privacy-model": ["docs", "privacy-model.md"],
  architecture: ["docs", "architecture.md"],
  "integration-guide": ["docs", "architecture.md"],
  llms: ["llms.txt"],
  "mcp-setup": ["docs", "ai", "mcp-setup.md"],
  "playbook-integration": ["docs", "ai", "playbook-integration.md"],
  "playbook-triage-and-repro": ["docs", "ai", "playbook-triage-and-repro.md"],
};

function getCandidateRoots(): { assetsRoot: string; repoRoot: string } {
  // Compiled dist layout: packages/cli/dist/src/assets.js -> ../assets
  return {
    assetsRoot: resolve(MODULE_DIR, "..", "assets"),
    repoRoot: resolve(MODULE_DIR, "..", "..", "..", ".."),
  };
}

export function readEmbeddedAsset(key: EmbeddedAssetKey): string {
  const { assetsRoot, repoRoot } = getCandidateRoots();
  const bundledPath = join(assetsRoot, ...ASSET_RELATIVE_PATHS[key]);
  if (existsSync(bundledPath)) {
    return readFileSync(bundledPath, "utf8");
  }

  const fallbackPath = join(repoRoot, ...REPO_FALLBACK_PATHS[key]);
  if (existsSync(fallbackPath)) {
    return readFileSync(fallbackPath, "utf8");
  }

  throw new Error(`Embedded asset not found: ${key}`);
}

export function readAiPlaybooksBundle(): string {
  const mcpSetup = readEmbeddedAsset("mcp-setup");
  const integration = readEmbeddedAsset("playbook-integration");
  const triage = readEmbeddedAsset("playbook-triage-and-repro");
  return [
    "# Playbooks IA de `report-any`",
    "",
    mcpSetup.trim(),
    "",
    "---",
    "",
    integration.trim(),
    "",
    "---",
    "",
    triage.trim(),
    "",
  ].join("\n");
}
