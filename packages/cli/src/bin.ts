#!/usr/bin/env node
import { realpathSync } from "node:fs";
import { resolve } from "node:path";
import process from "node:process";
import { pathToFileURL } from "node:url";
import {
  CLI_VERSION,
  CliError,
  EXIT_ERROR,
  EXIT_OK,
  createDefaultCliIo,
  type CliIo,
} from "./args.js";
import { runAuditCommand } from "./commands/audit.js";
import { runExportTestCommand } from "./commands/export-test.js";
import { runInitCommand } from "./commands/init.js";
import { runInspectCommand } from "./commands/inspect.js";
import { runMcpCommand } from "./commands/mcp.js";
import { runReplayCommand } from "./commands/replay.js";
import { runSendCommand } from "./commands/send.js";

const HELP_TEXT = `report-any v${CLI_VERSION} — CLI y servidor MCP read-only (0 deps)

Uso:
  report-any <comando> [opciones]

Comandos:
  init         [--dir <path>] [--dry-run] [--yes] [--format human|json]
  inspect      <file> [--format human|json] [--strict]
  send         <file> --endpoint <url> [--hmac-secret-env <VAR>] [--key-id <id>]
               [--naming-convention snake_case|camelCase] [--timeout-ms <ms>] [--dry-run]
  audit        [--reports <path>] [--exclude <glob>]... [--ui <path>] [--allowlist <file>]
               [--min-coverage <pct>] [--format human|json|sarif] [--fail-on-warning]
  export-test  <report-file> --framework playwright|cypress [--base-url <url>]
               [--out <file>] [--fixtures <json>] [--route-params <k=v,...>]
               [--mode regression|repro] [--strict-locators]
  replay       <report-file> --base-url <url> [--driver dry-run|cdp|playwright]
               [--fixtures <json>] [--route-params <k=v,...>] [--cdp-url <url>]
               [--headed] [--slow-mo <ms>] [--timeout-ms <ms>] [--expect-error]
  mcp          [--reports-dir <path>] [--project-dir <path>]

Opciones globales:
  -h, --help     Muestra esta ayuda
  -v, --version  Muestra la version del CLI

Codigos de salida:
  0  Exito / auditoria limpia
  1  Error de uso, IO, esquema o replay
  2  Violacion de privacidad, esquema en audit o data-ra-key dinamica insegura
  3  Cobertura UI por debajo de --min-coverage (sin violacion de privacidad)
`;

export async function runCli(
  argv: readonly string[],
  io: CliIo = createDefaultCliIo(),
): Promise<number> {
  const first = argv[0];
  if (!first || first === "-h" || first === "--help" || first === "help") {
    io.stdout(HELP_TEXT);
    return EXIT_OK;
  }
  if (first === "-v" || first === "--version") {
    io.stdout(`${CLI_VERSION}\n`);
    return EXIT_OK;
  }

  const rest = argv.slice(1);
  try {
    switch (first) {
      case "init":
        return await runInitCommand(rest, io);
      case "inspect":
        return await runInspectCommand(rest, io);
      case "send":
        return await runSendCommand(rest, io);
      case "audit":
        return await runAuditCommand(rest, io);
      case "export-test":
        return await runExportTestCommand(rest, io);
      case "replay":
        return await runReplayCommand(rest, io);
      case "mcp":
        return await runMcpCommand(rest, io);
      default:
        io.stderr(`Comando desconocido: "${first}". Ejecuta "report-any --help".\n`);
        return EXIT_ERROR;
    }
  } catch (err) {
    if (err instanceof CliError) {
      io.stderr(`ERROR: ${err.message}\n`);
      return err.exitCode;
    }
    io.stderr(`ERROR: ${err instanceof Error ? err.message : String(err)}\n`);
    return EXIT_ERROR;
  }
}

function isDirectEntrypoint(): boolean {
  const entry = process.argv[1];
  if (!entry) {
    return false;
  }
  try {
    const resolvedEntry = pathToFileURL(realpathSync(resolve(entry))).href;
    return resolvedEntry === import.meta.url;
  } catch {
    return pathToFileURL(resolve(entry)).href === import.meta.url;
  }
}

if (isDirectEntrypoint()) {
  const exitCode = await runCli(process.argv.slice(2));
  process.exitCode = exitCode;
}
