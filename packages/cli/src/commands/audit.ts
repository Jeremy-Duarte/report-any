import { resolve } from "node:path";
import {
  CliError,
  EXIT_COVERAGE_BELOW_MIN,
  EXIT_ERROR,
  EXIT_OK,
  EXIT_PRIVACY_VIOLATION,
  parseCliArgs,
  readJsonFile,
  type CliIo,
} from "../args.js";
import { auditReportsPath, type AuditFinding } from "../audit/privacy-auditor.js";
import { formatSarifReport } from "../audit/sarif.js";
import {
  scanUiCoveragePath,
  type UiAllowlistConfig,
  type UiCoverageScanResult,
} from "../audit/ui-coverage-scanner.js";

function parseMinCoverage(raw: string | undefined): number | undefined {
  if (raw === undefined) {
    return undefined;
  }
  const value = Number(raw);
  if (!Number.isFinite(value) || value < 0 || value > 100) {
    throw new CliError(`Flag --min-coverage debe estar entre 0 y 100, recibido "${raw}".`, EXIT_ERROR);
  }
  return value;
}

async function loadAllowlist(filePath: string): Promise<UiAllowlistConfig> {
  const raw = await readJsonFile(filePath);
  if (raw === null || typeof raw !== "object") {
    throw new CliError(`Allowlist invalida en "${filePath}".`, EXIT_ERROR);
  }
  if (Array.isArray(raw)) {
    if (!raw.every((item) => typeof item === "string")) {
      throw new CliError(`Allowlist en "${filePath}" debe contener solo strings.`, EXIT_ERROR);
    }
    return { allowed_keys: [...raw], allowed_key_prefixes: [] };
  }
  const obj = raw as Record<string, unknown>;
  const keys = Array.isArray(obj.allowed_keys)
    ? obj.allowed_keys.filter((k): k is string => typeof k === "string")
    : [];
  const prefixes = Array.isArray(obj.allowed_key_prefixes)
    ? obj.allowed_key_prefixes.filter((p): p is string => typeof p === "string")
    : [];
  return { allowed_keys: keys, allowed_key_prefixes: prefixes };
}

export async function runAuditCommand(argv: readonly string[], io: CliIo): Promise<number> {
  const parsed = parseCliArgs(argv, {
    options: {
      reports: { type: "string" },
      exclude: { type: "string", multiple: true },
      ui: { type: "string" },
      allowlist: { type: "string" },
      "min-coverage": { type: "string" },
      format: { type: "string", default: "human" },
      "fail-on-warning": { type: "boolean", default: false },
    },
    allowPositionals: false,
    strict: true,
  });

  const format = parsed.values.format ?? "human";
  if (format !== "human" && format !== "json" && format !== "sarif") {
    throw new CliError(`Formato invalido "${format}". Usa human, json o sarif.`, EXIT_ERROR);
  }

  const rawExcludes = parsed.values.exclude ?? [];
  const excludePatterns: string[] = [];
  for (const pattern of rawExcludes) {
    if (pattern.trim().length === 0) {
      throw new CliError("Flag --exclude requiere un patron glob no vacio.", EXIT_ERROR);
    }
    excludePatterns.push(pattern);
  }

  const reportsArg = parsed.values.reports;
  const uiArg = parsed.values.ui;
  if (!reportsArg && !uiArg) {
    throw new CliError(
      "Uso: report-any audit [--reports <path>] [--exclude <glob>]... [--ui <path>] [--allowlist <file>] [--min-coverage <pct>] [--format human|json|sarif] [--fail-on-warning]",
      EXIT_ERROR,
    );
  }

  const minCoverage = parseMinCoverage(parsed.values["min-coverage"]);
  const failOnWarning = Boolean(parsed.values["fail-on-warning"]);

  const allowlist = parsed.values.allowlist
    ? await loadAllowlist(resolve(io.cwd, parsed.values.allowlist))
    : undefined;

  const findings: AuditFinding[] = [];
  let reportsFilesScanned = 0;
  let uiResult: UiCoverageScanResult | null = null;

  try {
    if (reportsArg) {
      const reportRes = await auditReportsPath(
        resolve(io.cwd, reportsArg),
        excludePatterns.length > 0 ? { excludePatterns } : {},
      );
      reportsFilesScanned = reportRes.files_scanned;
      findings.push(...reportRes.findings);
    }
    if (uiArg) {
      uiResult = await scanUiCoveragePath(
        resolve(io.cwd, uiArg),
        allowlist ? { allowlist } : {},
      );
      findings.push(...uiResult.findings);
    }
  } catch (err) {
    if (err instanceof CliError) {
      throw err;
    }
    throw new CliError(err instanceof Error ? err.message : String(err), EXIT_ERROR);
  }

  const hasPrivacyOrSchemaError = findings.some(
    (f) => (f.category === "privacy" || f.category === "schema") && f.severity === "error",
  );
  const coverageBelowMin =
    minCoverage !== undefined && uiResult !== null && uiResult.coverage_pct < minCoverage;
  const hasWarnings = findings.some((f) => f.severity === "warning");

  const exitCode = hasPrivacyOrSchemaError
    ? EXIT_PRIVACY_VIOLATION
    : coverageBelowMin || (failOnWarning && hasWarnings)
      ? EXIT_COVERAGE_BELOW_MIN
      : EXIT_OK;

  if (format === "sarif") {
    io.stdout(`${JSON.stringify(formatSarifReport(findings, io.cwd), null, 2)}\n`);
    return exitCode;
  }

  if (format === "json") {
    io.stdout(
      `${JSON.stringify(
        {
          exit_code: exitCode,
          reports_files_scanned: reportsFilesScanned,
          ui: uiResult
            ? {
                files_scanned: uiResult.files_scanned,
                interactive_elements: uiResult.interactive_elements,
                covered_elements: uiResult.covered_elements,
                ignored_elements: uiResult.ignored_elements,
                coverage_pct: uiResult.coverage_pct,
                min_coverage_pct: minCoverage ?? null,
              }
            : null,
          findings,
        },
        null,
        2,
      )}\n`,
    );
    return exitCode;
  }

  const lines = [
    `report-any audit (exit ${exitCode})`,
    `Reportes escaneados: ${reportsFilesScanned}`,
  ];
  if (uiResult) {
    lines.push(
      `Archivos UI escaneados: ${uiResult.files_scanned}`,
      `Cobertura data-ra-key: ${uiResult.covered_elements}/${uiResult.interactive_elements} (${uiResult.coverage_pct}%${minCoverage !== undefined ? `, minimo ${minCoverage}%` : ""}, ignorados: ${uiResult.ignored_elements})`,
    );
  }
  lines.push(`Hallazgos totales: ${findings.length}`);
  for (const f of findings) {
    const loc = f.line !== undefined ? `:${f.line}:${f.column ?? 1}` : "";
    lines.push(`  - [${f.severity.toUpperCase()}] (${f.rule_id}) ${f.file}${loc} — ${f.message}`);
  }
  io.stdout(`${lines.join("\n")}\n`);
  return exitCode;
}
