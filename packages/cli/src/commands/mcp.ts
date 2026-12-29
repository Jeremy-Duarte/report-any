import { resolve } from "node:path";
import {
  CliError,
  EXIT_ERROR,
  EXIT_OK,
  parseCliArgs,
  type CliIo,
} from "../args.js";
import { runMcpStdioServer } from "../mcp/server.js";

export async function runMcpCommand(argv: readonly string[], io: CliIo): Promise<number> {
  const parsed = parseCliArgs(argv, {
    options: {
      "reports-dir": { type: "string" },
      "project-dir": { type: "string" },
    },
    allowPositionals: false,
    strict: true,
  });

  const reportsDir = resolve(io.cwd, parsed.values["reports-dir"] ?? ".");
  const projectDir = resolve(io.cwd, parsed.values["project-dir"] ?? ".");

  try {
    await runMcpStdioServer(
      {
        reports_dir: reportsDir,
        project_dir: projectDir,
      },
      io,
    );
    return EXIT_OK;
  } catch (err) {
    throw new CliError(
      `No se pudo iniciar report-any mcp: ${err instanceof Error ? err.message : String(err)}`,
      EXIT_ERROR,
    );
  }
}
