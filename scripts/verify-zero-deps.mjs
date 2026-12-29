#!/usr/bin/env node
import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const ALLOWED_ROOT_DEV_DEPS = new Set(["typescript", "@types/node"]);
const SOURCE_EXT_RE = /\.(ts|mts|js|mjs)$/;

const errors = [];

function readJson(filePath) {
  return JSON.parse(readFileSync(filePath, "utf8"));
}

function checkRootPackage() {
  const pkgPath = join(ROOT, "package.json");
  const pkg = readJson(pkgPath);

  if (pkg.dependencies && Object.keys(pkg.dependencies).length > 0) {
    errors.push(`root package.json no debe declarar dependencies: ${JSON.stringify(pkg.dependencies)}`);
  }
  if (pkg.optionalDependencies && Object.keys(pkg.optionalDependencies).length > 0) {
    errors.push(
      `root package.json no debe declarar optionalDependencies: ${JSON.stringify(pkg.optionalDependencies)}`,
    );
  }

  for (const dep of Object.keys(pkg.devDependencies ?? {})) {
    if (!ALLOWED_ROOT_DEV_DEPS.has(dep)) {
      errors.push(`root package.json devDependency no permitida: "${dep}"`);
    }
  }
}

function walkFiles(dir) {
  const results = [];
  if (!statSync(dir, { throwIfNoEntry: false })?.isDirectory()) {
    return results;
  }

  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...walkFiles(full));
    } else if (entry.isFile() && SOURCE_EXT_RE.test(entry.name)) {
      results.push(full);
    }
  }

  return results;
}

function stripComments(source) {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|[^:\\])\/\/[^\n]*/g, "$1");
}

function extractImportSpecifiers(code) {
  const specifiers = [];
  const patterns = [
    /\bimport\s+(?:type\s+)?(?:[\w*{}\s,]+\s+from\s+)?["']([^"']+)["']/g,
    /\bexport\s+(?:type\s+)?(?:\*(?:\s+as\s+\w+)?|\{[^}]*\})\s+from\s+["']([^"']+)["']/g,
    /\bimport\s*\(\s*["']([^"']+)["']\s*\)/g,
    /\brequire\s*\(\s*["']([^"']+)["']\s*\)/g,
  ];

  for (const re of patterns) {
    let match;
    while ((match = re.exec(code)) !== null) {
      if (match[1]) {
        specifiers.push(match[1]);
      }
    }
  }

  return specifiers;
}

function isAllowedSpecifier(specifier, packageName) {
  if (specifier.startsWith("node:")) {
    return true;
  }
  if (specifier.startsWith("./") || specifier.startsWith("../")) {
    return true;
  }
  if (packageName !== "@report-any/core" && specifier === "@report-any/core") {
    return true;
  }
  return false;
}

function checkWorkspacePackages() {
  const packagesDir = join(ROOT, "packages");
  const entries = readdirSync(packagesDir, { withFileTypes: true }).filter((e) => e.isDirectory());

  if (entries.length === 0) {
    errors.push("No se encontraron paquetes dentro de packages/.");
    return;
  }

  for (const entry of entries) {
    const pkgDir = join(packagesDir, entry.name);
    const pkgJsonPath = join(pkgDir, "package.json");
    const pkg = readJson(pkgJsonPath);
    const pkgRel = relative(ROOT, pkgJsonPath);

    if (pkg.dependencies && Object.keys(pkg.dependencies).length > 0) {
      errors.push(`${pkgRel} debe tener dependencies vacio ({}); encontrado: ${JSON.stringify(pkg.dependencies)}`);
    }
    if (pkg.optionalDependencies && Object.keys(pkg.optionalDependencies).length > 0) {
      errors.push(`${pkgRel} no debe declarar optionalDependencies.`);
    }
    if (
      (Array.isArray(pkg.bundledDependencies) && pkg.bundledDependencies.length > 0) ||
      (Array.isArray(pkg.bundleDependencies) && pkg.bundleDependencies.length > 0)
    ) {
      errors.push(`${pkgRel} no debe declarar bundledDependencies.`);
    }

    const srcFiles = walkFiles(join(pkgDir, "src"));
    for (const file of srcFiles) {
      const code = stripComments(readFileSync(file, "utf8"));
      const specifiers = extractImportSpecifiers(code);
      for (const spec of specifiers) {
        if (!isAllowedSpecifier(spec, pkg.name)) {
          errors.push(
            `Import externo prohibido en ${relative(ROOT, file)}: "${spec}" (paquete ${pkg.name})`,
          );
        }
      }
    }
  }
}

checkRootPackage();
checkWorkspacePackages();

if (errors.length > 0) {
  process.stderr.write("verify:zero-deps FALLO:\n");
  for (const err of errors) {
    process.stderr.write(`  - ${err}\n`);
  }
  process.exit(1);
}

process.stdout.write("verify:zero-deps OK: 0 dependencias de runtime y 0 imports externos.\n");
