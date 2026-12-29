#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import process from "node:process";
import { pathToFileURL } from "node:url";

const ALLOWED_TYPES = [
  "feat",
  "fix",
  "perf",
  "docs",
  "refactor",
  "test",
  "chore",
  "build",
  "ci",
];

const ALLOWED_MODULES = [
  "schema",
  "core",
  "frame",
  "cli",
  "mcp",
  "privacy",
  "replay",
  "audit",
  "docs",
  "skills",
  "ci",
  "repo",
];

const HEADER_RE = new RegExp(
  `^(${ALLOWED_TYPES.join("|")})\\((${ALLOWED_MODULES.join("|")})\\): (.+)$`,
);

const MERGE_RE = /^Merge (branch|pull request|remote-tracking branch|tag) |^Merge '/;

const ALLOWED_UPPER_TOKENS = new Set([
  "HMAC",
  "SHA",
  "SHA256",
  "MCP",
  "CLI",
  "CDP",
  "JSON",
  "PII",
  "SARIF",
  "CI",
  "UI",
  "TS",
  "LTS",
  "RFC",
  "DOM",
  "API",
  "SDK",
  "URL",
  "URI",
  "UUID",
  "HTTP",
  "HTTPS",
  "ISO",
  "UTC",
  "ESM",
  "UTF",
  "AI",
  "IA",
  "PR",
  "PRs",
  "POS",
  "OS",
  "RAM",
  "PAN",
  "CSS",
  "HTML",
  "JSX",
  "TSX",
  "ID",
  "IDs",
  "CSPRNG",
  "WCAG",
  "ARIA",
  "IPC",
  "NDJSON",
  "RPC",
  "FR",
  "NFR",
  "ADR",
  "AGENTS.md",
  "COMMIT.md",
  "README.md",
  "CHANGELOG.md",
  "LICENSE",
]);

const MILESTONE_RE = /^M[1-9]\d?$/;
const UPPER_RE = /\p{Lu}/u;
const SCISSORS_LINE = "# ------------------------ >8 ------------------------";
const CO_AUTHOR_RE = /^co-authored-by:/i;
const BULLET_RE = /^- \S/;

function stripTokenPunctuation(token) {
  return token.replace(/^[\s"'`([<{]+/, "").replace(/[\s"'`)\]>},;:!?]+$/, "");
}

function isAllowedDescriptionToken(rawToken, isFirstToken) {
  const token = stripTokenPunctuation(rawToken);
  if (token.length === 0 || !UPPER_RE.test(token)) {
    return true;
  }

  if (ALLOWED_UPPER_TOKENS.has(token) || MILESTONE_RE.test(token)) {
    return true;
  }

  if (token.includes("-")) {
    const parts = token.split("-");
    if (
      parts.every((part) => {
        if (part.length === 0) return false;
        if (!UPPER_RE.test(part)) return true;
        return ALLOWED_UPPER_TOKENS.has(part) || MILESTONE_RE.test(part);
      })
    ) {
      if (isFirstToken && parts[0] && UPPER_RE.test(parts[0])) {
        return ALLOWED_UPPER_TOKENS.has(parts[0]) || MILESTONE_RE.test(parts[0]);
      }
      return true;
    }
  }

  if (isFirstToken) {
    return false;
  }

  return false;
}

function normalizeCommitLines(rawMessage) {
  const rawLines = rawMessage.replace(/\r\n/g, "\n").replace(/\r/g, "\n").split("\n");
  const lines = [];

  for (const line of rawLines) {
    if (line === SCISSORS_LINE) {
      break;
    }
    if (line.startsWith("#")) {
      continue;
    }
    lines.push(line);
  }

  while (lines.length > 0 && (lines[lines.length - 1] ?? "").trim() === "") {
    lines.pop();
  }

  return lines;
}

export function validateCommitMessage(rawMessage) {
  const errors = [];
  const lines = normalizeCommitLines(rawMessage);

  if (lines.length === 0 || (lines[0] ?? "").trim() === "") {
    return ["El mensaje de commit no puede estar vacio."];
  }

  const header = lines[0] ?? "";
  if (MERGE_RE.test(header)) {
    return [];
  }

  const headerLength = Array.from(header).length;
  if (headerLength > 72) {
    errors.push(`El encabezado supera 72 caracteres (${headerLength}): "${header}"`);
  }

  const headerMatch = HEADER_RE.exec(header);
  if (!headerMatch) {
    errors.push(
      `Encabezado invalido: "${header}". Formato requerido: <tipo>(<modulo>): <descripcion>`,
    );
  } else {
    const description = headerMatch[3] ?? "";
    if (description.trim() !== description) {
      errors.push("La descripcion del encabezado no debe iniciar ni terminar con espacios.");
    }
    if (description.endsWith(".")) {
      errors.push("El encabezado no debe terminar con punto final.");
    }

    const tokens = description.split(/\s+/).filter(Boolean);
    for (let i = 0; i < tokens.length; i += 1) {
      const token = tokens[i] ?? "";
      if (!isAllowedDescriptionToken(token, i === 0)) {
        errors.push(
          `La descripcion debe ir en minusculas (salvo siglas permitidas). Token invalido: "${token}"`,
        );
      }
    }
  }

  if (lines.length < 3) {
    errors.push(
      "Se prohiben commits de una sola linea: se requiere linea en blanco y cuerpo con vinetas (- ...).",
    );
  } else {
    if ((lines[1] ?? "") !== "") {
      errors.push("Debe haber exactamente una linea en blanco entre el encabezado y el cuerpo.");
    }

    const bodyLines = lines.slice(2);
    const hasBullet = bodyLines.some((line) => BULLET_RE.test(line));
    if (!hasBullet) {
      errors.push("El cuerpo del commit debe incluir al menos una vineta (- ...).");
    }
  }

  for (const line of lines) {
    if (CO_AUTHOR_RE.test(line.trim())) {
      errors.push("No se permite incluir Co-authored-by en los mensajes de commit.");
      break;
    }
  }

  return errors;
}

function usage() {
  process.stderr.write(
    "Uso: node scripts/validate-commit-msg.mjs (--file <ruta> | --range <base..head>)\n",
  );
  process.exit(1);
}

function main() {
  const args = process.argv.slice(2);
  if (args.length !== 2) {
    usage();
  }

  const mode = args[0];
  const target = args[1];
  if (!target) {
    usage();
  }

  if (mode === "--file") {
    const content = readFileSync(target, "utf8");
    const errors = validateCommitMessage(content);
    if (errors.length > 0) {
      process.stderr.write("ERROR: mensaje de commit no cumple COMMIT.md:\n");
      for (const err of errors) {
        process.stderr.write(`  - ${err}\n`);
      }
      process.exit(1);
    }
    return;
  }

  if (mode === "--range") {
    const revList = execFileSync("git", ["rev-list", "--no-merges", target], {
      encoding: "utf8",
    }).trim();

    if (revList.length === 0) {
      process.stdout.write(`commit-lint: 0 commits no-merge en rango ${target}\n`);
      return;
    }

    const shas = revList.split("\n").filter(Boolean);
    let failed = 0;

    for (const sha of shas) {
      const message = execFileSync("git", ["log", "-1", "--format=%B", sha], {
        encoding: "utf8",
      });
      const errors = validateCommitMessage(message);
      if (errors.length > 0) {
        failed += 1;
        process.stderr.write(`ERROR en commit ${sha.slice(0, 12)}:\n`);
        for (const err of errors) {
          process.stderr.write(`  - ${err}\n`);
        }
      }
    }

    if (failed > 0) {
      process.stderr.write(`commit-lint fallo: ${failed}/${shas.length} commits invalidos.\n`);
      process.exit(1);
    }

    process.stdout.write(`commit-lint OK: ${shas.length} commit(s) validados en ${target}\n`);
    return;
  }

  usage();
}

const isDirectRun =
  process.argv[1] !== undefined &&
  pathToFileURL(resolve(process.argv[1])).href === import.meta.url;

if (isDirectRun) {
  main();
}
