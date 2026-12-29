import { resolve } from "node:path";
import {
  CliError,
  EXIT_ERROR,
  EXIT_OK,
  EXIT_PRIVACY_VIOLATION,
  parseCliArgs,
  readJsonFile,
  type CliIo,
} from "../args.js";
import { auditReportPayload } from "../audit/privacy-auditor.js";

export async function runInspectCommand(argv: readonly string[], io: CliIo): Promise<number> {
  const parsed = parseCliArgs(argv, {
    options: {
      format: { type: "string", default: "human" },
      strict: { type: "boolean", default: false },
    },
    allowPositionals: true,
    strict: true,
  });

  const format = parsed.values.format ?? "human";
  if (format !== "human" && format !== "json") {
    throw new CliError(`Formato invalido "${format}". Usa human o json.`, EXIT_ERROR);
  }

  const fileArg = parsed.positionals[0];
  if (!fileArg) {
    throw new CliError("Uso: report-any inspect <file> [--format human|json] [--strict]", EXIT_ERROR);
  }

  const filePath = resolve(io.cwd, fileArg);
  const rawPayload = await readJsonFile(filePath);
  const { findings, summary } = auditReportPayload(rawPayload, filePath);

  const hasPrivacyViolation = findings.some((f) => f.category === "privacy");
  const hasSchemaError = !summary.valid_schema;
  const hasWarnings = findings.some((f) => f.severity === "warning");
  const strict = Boolean(parsed.values.strict);

  const exitCode = hasPrivacyViolation
    ? EXIT_PRIVACY_VIOLATION
    : hasSchemaError || (strict && hasWarnings)
      ? EXIT_ERROR
      : EXIT_OK;

  const report = summary.normalized_report;

  if (format === "json") {
    io.stdout(
      `${JSON.stringify(
        {
          file: filePath,
          valid: summary.valid_schema,
          privacy_clean: summary.privacy_clean,
          exit_code: exitCode,
          summary: report
            ? {
                report_id: report.report_id,
                category: report.category,
                created_at: report.created_at,
                app: report.app,
                error_fingerprint: report.error_fingerprint ?? null,
                ticket_ref: report.ticket_ref ?? null,
                state_flags: report.state_flags ?? null,
                subject: report.subject ?? null,
                privacy: report.privacy,
                breadcrumb_count: report.breadcrumbs.length,
                breadcrumbs: report.breadcrumbs.map((b) => ({
                  seq: b.seq,
                  ts: b.ts,
                  type: b.type,
                  action: b.action,
                  target_key: b.target_key,
                  target_source: b.target_source ?? null,
                  route: b.route ?? null,
                })),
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
    `report-any inspect: ${filePath}`,
    `Esquema: ${summary.valid_schema ? "VALIDO" : "INVALIDO"}`,
    `Privacidad: ${summary.privacy_clean ? "LIMPIO" : "FUGA DETECTADA"}`,
  ];

  if (report) {
    lines.push(
      `report_id: ${report.report_id}`,
      `category: ${report.category}`,
      `app: ${report.app.name}@${report.app.version}`,
      `error_fingerprint: ${report.error_fingerprint ?? "(ninguno)"}`,
      `ticket_ref: ${report.ticket_ref ? `${report.ticket_ref.provider}:${report.ticket_ref.id}` : "(ninguno)"}`,
      `privacy.mode: ${report.privacy.mode}`,
      `privacy.redaction_count: ${report.privacy.redaction_count}`,
      `state_flags: ${report.state_flags ? JSON.stringify(report.state_flags) : "(ninguno)"}`,
      `subject: ${report.subject ? JSON.stringify(report.subject) : "(ninguno)"}`,
      `breadcrumbs (${report.breadcrumbs.length}):`,
      ...report.breadcrumbs.map(
        (b) =>
          `  #${b.seq} [${b.type}] ${b.action} -> ${b.target_key}${b.target_source ? ` (${b.target_source})` : ""}${b.route ? ` @ ${b.route}` : ""}`,
      ),
    );
  }

  if (findings.length > 0) {
    lines.push("", "Hallazgos:");
    for (const f of findings) {
      lines.push(`  - [${f.severity.toUpperCase()}] (${f.rule_id}) ${f.message}`);
    }
  }

  io.stdout(`${lines.join("\n")}\n`);
  return exitCode;
}
