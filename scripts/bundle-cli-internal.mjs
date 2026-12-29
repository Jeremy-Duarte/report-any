#!/usr/bin/env node
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const CORE_DIST_SRC = join(ROOT, "packages", "core", "dist", "src");
const CLI_DIST = join(ROOT, "packages", "cli", "dist");
const CLI_DIST_SRC = join(CLI_DIST, "src");
const INTERNAL_CORE_DIR = join(CLI_DIST, "internal-core");
const ASSETS_DIR = join(CLI_DIST, "assets");
const ASSETS_DOCS_DIR = join(ASSETS_DIR, "docs");
const BIN_PATH = join(CLI_DIST_SRC, "bin.js");

const ASSET_COPIES = [
  { src: join(ROOT, "schema", "report.v1.json"), dest: join(ASSETS_DIR, "report.v1.json") },
  {
    src: join(ROOT, "docs", "privacy-model.md"),
    dest: join(ASSETS_DOCS_DIR, "privacy-model.md"),
  },
  {
    src: join(ROOT, "docs", "architecture.md"),
    dest: join(ASSETS_DOCS_DIR, "architecture.md"),
  },
  { src: join(ROOT, "llms.txt"), dest: join(ASSETS_DIR, "llms.txt") },
  {
    src: join(ROOT, "docs", "ai", "mcp-setup.md"),
    dest: join(ASSETS_DOCS_DIR, "mcp-setup.md"),
  },
  {
    src: join(ROOT, "docs", "ai", "playbook-integration.md"),
    dest: join(ASSETS_DOCS_DIR, "playbook-integration.md"),
  },
  {
    src: join(ROOT, "docs", "ai", "playbook-triage-and-repro.md"),
    dest: join(ASSETS_DOCS_DIR, "playbook-triage-and-repro.md"),
  },
];

const INTEGRATION_GUIDE_SUMMARY = `# Guía resumida de integración multi-stack (\`report-any\`)

Esta guía embebida resume cómo integrar \`@report-any/core\` y \`@report-any/frame\` en modo **Key-Only** sin dependencias de runtime.

## Reglas comunes en todos los stacks

- Instala con \`pnpm add @report-any/core @report-any/frame\`.
- Mantén \`privacy.mode: "key-only"\`, \`key_policy: "data-attr-only"\` y \`unkeyed_behavior: "drop"\`.
- Añade \`data-ra-key\` estáticos en minúsculas (\`^[a-z][a-z0-9._:-]{0,127}$\`); nunca interpoles datos de usuario.
- Marca campos sensibles o áreas excluidas con \`data-ra-ignore\`.
- Nunca incrustes secretos HMAC en bundles frontend públicos.
- Audita en CI con \`report-any audit --ui src --min-coverage 85\`.

## Resumen por stack

- **Vanilla HTML:** importa \`@report-any/frame/register\`, asigna \`frame.reporter\` y \`frame.categories\`.
- **Svelte 4/5:** usa \`bind:this={frameEl}\` y enlaza \`reporter\` y \`categories\` en \`onMount\`; limpia en el teardown.
- **React 18/19:** usa \`useRef<ReportAnyFrameElement>\` + \`useEffect\` para asignar propiedades y listeners \`ra:*\`.
- **Vue 3:** configura \`compilerOptions.isCustomElement: tag => tag === "report-any-frame"\` y enlaza mediante template ref.
- **Angular:** añade \`CUSTOM_ELEMENTS_SCHEMA\` y enlaza con \`@ViewChild\` en \`ngAfterViewInit\`.
- **Electron:** usa \`contextIsolation: true\` y \`nodeIntegration: false\`; envía el reporte sanitizado vía preload/IPC hacia el main process.
- **Tauri v2:** usa \`platform: "tauri"\`, \`IndexedDbStorageAdapter\` y un \`TransportAdapter\` custom hacia sidecar HTTP local o comando IPC.
- **Node 26 headless:** usa \`createReporter\` con \`HttpWebhookTransport\` (secreto HMAC desde env var) y \`MemoryStorageAdapter\` o adaptador persistente.
- **Sidecar custom:** implementa \`TransportAdapter\` (\`send(report, ctx)\`), serializa con \`serializeReport\`, envía \`X-Report-Any-Fingerprint\` y mapea \`ticket_ref\`.
`;

function toPosixRelative(fromDir, toFile) {
  const rel = relative(fromDir, toFile).split(sep).join("/");
  return rel.startsWith(".") ? rel : `./${rel}`;
}

function collectFiles(dir, predicate) {
  const out = [];
  if (!existsSync(dir)) {
    return out;
  }
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...collectFiles(full, predicate));
    } else if (entry.isFile() && predicate(entry.name)) {
      out.push(full);
    }
  }
  return out;
}

function rewriteCoreSpecifiers() {
  const targetIndex = join(INTERNAL_CORE_DIR, "index.js");
  const files = collectFiles(
    CLI_DIST_SRC,
    (name) => name.endsWith(".js") || name.endsWith(".d.ts"),
  );

  const importExportRe =
    /(\b(?:import|export)\s+(?:type\s+)?(?:[\w*{}\s,]+\s+from\s+)?)(["'])@report-any\/core\2/g;
  const dynamicImportRe = /(\bimport\s*\(\s*)(["'])@report-any\/core\2(\s*\))/g;
  const checkRemainingRe =
    /\b(?:import|export)\s+(?:type\s+)?(?:[\w*{}\s,]+\s+from\s+)?["']@report-any\/core["']|\bimport\s*\(\s*["']@report-any\/core["']\s*\)/;

  let rewrittenCount = 0;

  for (const file of files) {
    const original = readFileSync(file, "utf8");
    const relTarget = toPosixRelative(dirname(file), targetIndex);
    const updated = original
      .replace(importExportRe, `$1$2${relTarget}$2`)
      .replace(dynamicImportRe, `$1$2${relTarget}$2$3`);

    if (updated !== original) {
      writeFileSync(file, updated, "utf8");
      rewrittenCount += 1;
    }

    if (file.endsWith(".js") && checkRemainingRe.test(updated)) {
      throw new Error(`Referencia residual a "@report-any/core" en ${relative(ROOT, file)}`);
    }
  }

  return rewrittenCount;
}

function main() {
  if (!existsSync(CORE_DIST_SRC)) {
    throw new Error(`Falta ${relative(ROOT, CORE_DIST_SRC)}; ejecuta tsc -b primero.`);
  }
  if (!existsSync(CLI_DIST_SRC)) {
    throw new Error(`Falta ${relative(ROOT, CLI_DIST_SRC)}; ejecuta tsc -b primero.`);
  }

  // 1. Replace internal-core copy deterministically.
  rmSync(INTERNAL_CORE_DIR, { recursive: true, force: true });
  mkdirSync(INTERNAL_CORE_DIR, { recursive: true });
  cpSync(CORE_DIST_SRC, INTERNAL_CORE_DIR, { recursive: true });

  // 2. Replace embedded assets deterministically.
  rmSync(ASSETS_DIR, { recursive: true, force: true });
  mkdirSync(ASSETS_DOCS_DIR, { recursive: true });
  for (const item of ASSET_COPIES) {
    if (!existsSync(item.src)) {
      throw new Error(`Falta asset requerido: ${relative(ROOT, item.src)}`);
    }
    cpSync(item.src, item.dest);
  }
  writeFileSync(
    join(ASSETS_DOCS_DIR, "integration-guide.md"),
    INTEGRATION_GUIDE_SUMMARY,
    "utf8",
  );

  // 3. Rewrite @report-any/core specifiers inside packages/cli/dist/src/**/*.{js,d.ts}.
  const rewritten = rewriteCoreSpecifiers();

  // 4. Mark CLI binary executable.
  if (!existsSync(BIN_PATH)) {
    throw new Error(`No se encontro binario compilado: ${relative(ROOT, BIN_PATH)}`);
  }
  chmodSync(BIN_PATH, 0o755);

  process.stdout.write(
    `bundle-cli-internal OK: internal-core copiado, ${ASSET_COPIES.length + 1} assets embebidos, ${rewritten} archivo(s) reescrito(s).\n`,
  );
}

main();
