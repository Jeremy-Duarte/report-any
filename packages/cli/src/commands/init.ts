import { existsSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import {
  CliError,
  EXIT_ERROR,
  EXIT_OK,
  parseCliArgs,
  type CliIo,
} from "../args.js";
import { generateIntegrationSnippet } from "../snippet-generator.js";
import { detectProjectStack } from "../stack-detector.js";

export async function runInitCommand(argv: readonly string[], io: CliIo): Promise<number> {
  const parsed = parseCliArgs(argv, {
    options: {
      dir: { type: "string" },
      "dry-run": { type: "boolean", default: false },
      yes: { type: "boolean", default: false },
      format: { type: "string", default: "human" },
    },
    allowPositionals: false,
    strict: true,
  });

  const format = parsed.values.format ?? "human";
  if (format !== "human" && format !== "json") {
    throw new CliError(`Formato invalido "${format}". Usa human o json.`, EXIT_ERROR);
  }

  const targetDir = resolve(io.cwd, parsed.values.dir ?? ".");
  const dryRun = Boolean(parsed.values["dry-run"]);

  let stack;
  try {
    stack = await detectProjectStack(targetDir);
  } catch (err) {
    throw new CliError(
      `No se pudo inspeccionar "${targetDir}": ${err instanceof Error ? err.message : String(err)}`,
      EXIT_ERROR,
    );
  }

  const hasSrcDir = existsSync(join(targetDir, "src"));
  const hasSrcLibDir = existsSync(join(targetDir, "src", "lib"));
  const isSvelteKit =
    stack.ui_framework === "svelte" &&
    (stack.evidence.includes("dep:@sveltejs/kit") || hasSrcLibDir);
  const setupBaseName = stack.has_typescript ? "report-any.setup.ts" : "report-any.setup.mjs";
  const setupFilename = isSvelteKit
    ? `src/lib/${setupBaseName}`
    : hasSrcDir
      ? `src/${setupBaseName}`
      : setupBaseName;

  const snippet = generateIntegrationSnippet({
    stack: stack.primary_stack,
    ui_framework: stack.ui_framework,
    package_manager: stack.package_manager,
    has_typescript: stack.has_typescript,
    setup_filename: setupFilename,
    ui_audit_dir: hasSrcDir ? "src" : ".",
    is_sveltekit: isSvelteKit,
    privacy_mode: "key-only",
    naming_convention: "snake_case",
  });

  const plannedFiles: Array<{ path: string; content: string; action: "create" | "skip-exists" }> = [
    {
      path: join(targetDir, snippet.setup_filename),
      content: snippet.setup_code,
      action: existsSync(join(targetDir, snippet.setup_filename)) ? "skip-exists" : "create",
    },
    {
      path: join(targetDir, "report-any.ci-audit.yml"),
      content: snippet.ci_audit_snippet,
      action: existsSync(join(targetDir, "report-any.ci-audit.yml")) ? "skip-exists" : "create",
    },
  ];

  const writtenFiles: string[] = [];
  if (!dryRun) {
    for (const file of plannedFiles) {
      if (file.action === "skip-exists") {
        continue;
      }
      await mkdir(dirname(file.path), { recursive: true });
      await writeFile(file.path, file.content, "utf8");
      writtenFiles.push(file.path);
    }
  }

  if (format === "json") {
    io.stdout(
      `${JSON.stringify(
        {
          dry_run: dryRun,
          detected_stack: stack,
          install_command: snippet.install_command,
          privacy_mode: snippet.privacy_mode,
          planned_files: plannedFiles.map((f) => ({ path: f.path, action: f.action })),
          written_files: writtenFiles,
          ui_snippet: snippet.ui_snippet,
          notes: snippet.notes,
        },
        null,
        2,
      )}\n`,
    );
    return EXIT_OK;
  }

  const lines = [
    `report-any init (${dryRun ? "dry-run" : "aplicado"})`,
    `Directorio: ${stack.project_dir}`,
    `Stack detectado: ${stack.primary_stack} (todos: ${stack.stacks.join(", ")})`,
    `Package manager: ${stack.package_manager}`,
    `Instalacion recomendada: ${snippet.install_command}`,
    `Modo de privacidad: ${snippet.privacy_mode} (sin texto libre)`,
    "",
    "Archivos planificados:",
    ...plannedFiles.map((f) => `  - [${dryRun ? "plan" : f.action === "create" ? "creado" : "existente"}] ${f.path}`),
  ];

  if (snippet.ui_snippet) {
    lines.push("", "Snippet UI Key-Only (<report-any-frame>):", snippet.ui_snippet);
  }
  lines.push("", "Notas de seguridad:", ...snippet.notes.map((n) => `  - ${n}`), "");
  io.stdout(lines.join("\n"));
  return EXIT_OK;
}
