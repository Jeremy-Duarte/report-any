import { existsSync } from "node:fs";
import { readdir, readFile, realpath } from "node:fs/promises";
import { join, resolve } from "node:path";
import { isSubpathInside } from "./args.js";

const IGNORED_DIRS = new Set([
  "node_modules",
  ".git",
  "dist",
  "build",
  ".svelte-kit",
  ".next",
  ".nuxt",
  "coverage",
]);

async function hasTypeScriptFilesInDir(dir: string): Promise<boolean> {
  if (!existsSync(dir)) {
    return false;
  }
  const entries = await readdir(dir, { withFileTypes: true });
  for (const entry of entries) {
    if (IGNORED_DIRS.has(entry.name)) {
      continue;
    }
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (await hasTypeScriptFilesInDir(full)) {
        return true;
      }
    } else if (entry.isFile()) {
      const lower = entry.name.toLowerCase();
      if ((lower.endsWith(".ts") || lower.endsWith(".tsx")) && !lower.endsWith(".d.ts")) {
        return true;
      }
    }
  }
  return false;
}

export type DetectedStackName =
  | "svelte"
  | "react"
  | "vue"
  | "angular"
  | "vanilla-html"
  | "electron"
  | "tauri"
  | "node";

export type PackageManagerName = "pnpm" | "npm" | "yarn" | "bun" | "unknown";

export interface DetectedProjectStack {
  project_dir: string;
  primary_stack: DetectedStackName;
  stacks: DetectedStackName[];
  ui_framework: "svelte" | "react" | "vue" | "angular" | "vanilla-html" | null;
  desktop_host: "electron" | "tauri" | null;
  package_manager: PackageManagerName;
  has_typescript: boolean;
  recommended_packages: string[];
  evidence: string[];
}

interface PackageJsonShape {
  packageManager?: unknown;
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
  peerDependencies?: Record<string, string>;
}

function collectDeps(pkg: PackageJsonShape | null): Set<string> {
  const deps = new Set<string>();
  if (!pkg) {
    return deps;
  }
  for (const section of [pkg.dependencies, pkg.devDependencies, pkg.peerDependencies]) {
    if (section && typeof section === "object") {
      for (const name of Object.keys(section)) {
        deps.add(name);
      }
    }
  }
  return deps;
}

async function readPackageJsonIfSafe(
  dir: string,
  confinedRootReal: string | undefined,
): Promise<PackageJsonShape | null> {
  const pkgPath = join(dir, "package.json");
  if (!existsSync(pkgPath)) {
    return null;
  }
  if (confinedRootReal !== undefined) {
    const resolved = await realpath(pkgPath);
    if (!isSubpathInside(confinedRootReal, resolved)) {
      throw new Error("package.json symlink escapes confined project directory");
    }
  }
  const text = await readFile(pkgPath, "utf8");
  const parsed: unknown = JSON.parse(text);
  if (parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)) {
    return parsed as PackageJsonShape;
  }
  return null;
}

function detectPackageManager(dir: string, pkg: PackageJsonShape | null): PackageManagerName {
  if (typeof pkg?.packageManager === "string") {
    if (pkg.packageManager.startsWith("pnpm@")) return "pnpm";
    if (pkg.packageManager.startsWith("npm@")) return "npm";
    if (pkg.packageManager.startsWith("yarn@")) return "yarn";
    if (pkg.packageManager.startsWith("bun@")) return "bun";
  }
  if (existsSync(join(dir, "pnpm-lock.yaml")) || existsSync(join(dir, "pnpm-workspace.yaml"))) {
    return "pnpm";
  }
  if (existsSync(join(dir, "bun.lock")) || existsSync(join(dir, "bun.lockb"))) {
    return "bun";
  }
  if (existsSync(join(dir, "yarn.lock"))) {
    return "yarn";
  }
  if (existsSync(join(dir, "package-lock.json"))) {
    return "npm";
  }
  return "unknown";
}

function hasAny(dir: string, names: readonly string[]): string | null {
  for (const name of names) {
    if (existsSync(join(dir, name))) {
      return name;
    }
  }
  return null;
}

export async function detectProjectStack(
  projectDir: string,
  options: { confinedRootReal?: string } = {},
): Promise<DetectedProjectStack> {
  const absDir = resolve(projectDir);
  if (options.confinedRootReal !== undefined) {
    const targetReal = await realpath(absDir);
    if (!isSubpathInside(options.confinedRootReal, targetReal)) {
      throw new Error("Target path escapes confined project directory");
    }
  }

  const pkg = await readPackageJsonIfSafe(absDir, options.confinedRootReal);
  const deps = collectDeps(pkg);
  const evidence: string[] = [];
  const stacks: DetectedStackName[] = [];

  let uiFramework: DetectedProjectStack["ui_framework"] = null;
  let desktopHost: DetectedProjectStack["desktop_host"] = null;

  const svelteCfg = hasAny(absDir, ["svelte.config.js", "svelte.config.ts", "svelte.config.mjs"]);
  if (deps.has("svelte") || deps.has("@sveltejs/kit") || svelteCfg) {
    uiFramework = "svelte";
    stacks.push("svelte");
    evidence.push(svelteCfg ? `config:${svelteCfg}` : "dep:svelte");
    if (deps.has("@sveltejs/kit")) {
      evidence.push("dep:@sveltejs/kit");
    }
  } else if (deps.has("react") || deps.has("react-dom") || deps.has("next")) {
    uiFramework = "react";
    stacks.push("react");
    evidence.push("dep:react");
  } else if (deps.has("vue") || deps.has("nuxt")) {
    uiFramework = "vue";
    stacks.push("vue");
    evidence.push("dep:vue");
  } else {
    const angularCfg = hasAny(absDir, ["angular.json"]);
    if (deps.has("@angular/core") || angularCfg) {
      uiFramework = "angular";
      stacks.push("angular");
      evidence.push(angularCfg ? "config:angular.json" : "dep:@angular/core");
    }
  }

  const tauriCfg = hasAny(absDir, [
    join("src-tauri", "tauri.conf.json"),
    "tauri.conf.json",
  ]);
  if (deps.has("@tauri-apps/api") || deps.has("@tauri-apps/cli") || tauriCfg) {
    desktopHost = "tauri";
    stacks.push("tauri");
    evidence.push(tauriCfg ? `config:${tauriCfg}` : "dep:@tauri-apps/api");
  } else {
    const electronCfg = hasAny(absDir, [
      "electron-builder.yml",
      "electron-builder.yaml",
      "electron-builder.json",
      "electron.vite.config.ts",
      "electron.vite.config.js",
    ]);
    if (deps.has("electron") || electronCfg) {
      desktopHost = "electron";
      stacks.push("electron");
      evidence.push(electronCfg ? `config:${electronCfg}` : "dep:electron");
    }
  }

  const htmlFile = hasAny(absDir, ["index.html", join("public", "index.html")]);
  if (!uiFramework && htmlFile) {
    uiFramework = "vanilla-html";
    stacks.push("vanilla-html");
    evidence.push(`file:${htmlFile}`);
  }

  if (stacks.length === 0) {
    stacks.push("node");
    if (pkg) {
      evidence.push("file:package.json");
    }
  } else if (desktopHost === null && uiFramework === null && pkg) {
    stacks.push("node");
  }

  const primaryStack: DetectedStackName = desktopHost ?? uiFramework ?? "node";
  const hasTsConfig = hasAny(absDir, ["tsconfig.json"]) !== null;
  const hasJsConfig = hasAny(absDir, ["jsconfig.json"]) !== null;
  const hasTsSourcesInSrc = await hasTypeScriptFilesInDir(join(absDir, "src"));
  const hasTypescript = hasTsConfig
    ? true
    : hasJsConfig
      ? hasTsSourcesInSrc
      : deps.has("typescript") || hasTsSourcesInSrc;
  const packageManager = detectPackageManager(absDir, pkg);
  const recommendedPackages =
    primaryStack === "node"
      ? ["@report-any/core"]
      : ["@report-any/core", "@report-any/frame"];

  return {
    project_dir: absDir,
    primary_stack: primaryStack,
    stacks,
    ui_framework: uiFramework,
    desktop_host: desktopHost,
    package_manager: packageManager,
    has_typescript: hasTypescript,
    recommended_packages: recommendedPackages,
    evidence,
  };
}
