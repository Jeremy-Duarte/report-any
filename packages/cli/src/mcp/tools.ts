import {
  DefaultScrubberPlugin,
  normalizeReportKeys,
  serializeReport,
  validateReport,
  type NamingConvention,
  type PrivacyMode,
  type ReportV1,
} from "@report-any/core";
import { auditReportPayload, auditReportsPath, type AuditFinding } from "../audit/privacy-auditor.js";
import { scanUiCoveragePath } from "../audit/ui-coverage-scanner.js";
import { exportCypressTest } from "../replay/cypress-exporter.js";
import { exportPlaywrightTest, type ExportTestMode } from "../replay/playwright-exporter.js";
import { buildReplayPlan, buildReproSteps } from "../replay/synthetic-fixtures.js";
import {
  generateIntegrationSnippet,
  normalizeStackName,
} from "../snippet-generator.js";
import { detectProjectStack } from "../stack-detector.js";
import { JSON_RPC_ERRORS, McpProtocolError, isPlainObject } from "./protocol.js";
import {
  listSafeReportFilenames,
  readSafeReportFile,
  resolveConfinedPath,
  type McpServerContext,
} from "./resources.js";

export interface McpToolDefinition {
  name: string;
  description: string;
  annotations: { readOnlyHint: true; destructiveHint: false; openWorldHint: false };
  inputSchema: Record<string, unknown>;
}

const READ_ONLY_ANNOTATIONS = {
  readOnlyHint: true as const,
  destructiveHint: false as const,
  openWorldHint: false as const,
};

export const MCP_TOOLS: readonly McpToolDefinition[] = [
  {
    name: "detect_project_stack",
    description: "Detecta stack, framework UI y gestor de paquetes dentro de --project-dir (solo lectura).",
    annotations: READ_ONLY_ANNOTATIONS,
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        subpath: { type: "string", description: "Subdirectorio relativo opcional dentro de --project-dir." },
      },
    },
  },
  {
    name: "list_reports",
    description: "Lista reportes JSON dentro de --reports-dir con metadatos seguros y estado de privacidad.",
    annotations: READ_ONLY_ANNOTATIONS,
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        limit: { type: "integer", minimum: 1, maximum: 200 },
        category: { type: "string" },
        fingerprint: { type: "string" },
      },
    },
  },
  {
    name: "inspect_report",
    description: "Normaliza, valida y re-scrubbea en memoria un reporte JSON dentro de --reports-dir.",
    annotations: READ_ONLY_ANNOTATIONS,
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["filename"],
      properties: {
        filename: { type: "string" },
        naming_convention: { type: "string", enum: ["snake_case", "camelCase"] },
      },
    },
  },
  {
    name: "build_repro_steps",
    description: "Genera pasos legibles de reproduccion a partir de breadcrumbs y ruta parametrizada.",
    annotations: READ_ONLY_ANNOTATIONS,
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["filename"],
      properties: {
        filename: { type: "string" },
      },
    },
  },
  {
    name: "build_replay_plan",
    description: "Compila un plan deterministico de replay con locators y fixtures sinteticos sin PII.",
    annotations: READ_ONLY_ANNOTATIONS,
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["filename", "base_url"],
      properties: {
        filename: { type: "string" },
        base_url: { type: "string" },
        route_params: { type: "object", additionalProperties: { type: "string" } },
        fixtures: { type: "object", additionalProperties: { type: "string" } },
      },
    },
  },
  {
    name: "export_test_snippet",
    description: "Genera codigo fuente de test Playwright o Cypress como string (cero escrituras a disco).",
    annotations: READ_ONLY_ANNOTATIONS,
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["filename", "framework", "base_url"],
      properties: {
        filename: { type: "string" },
        framework: { type: "string", enum: ["playwright", "cypress"] },
        base_url: { type: "string" },
        route_params: { type: "object", additionalProperties: { type: "string" } },
        fixtures: { type: "object", additionalProperties: { type: "string" } },
        mode: { type: "string", enum: ["regression", "repro"] },
        strict_locators: { type: "boolean" },
      },
    },
  },
  {
    name: "audit_privacy_and_coverage",
    description: "Audita privacidad de reportes y cobertura data-ra-key en plantillas UI bajo rutas confinadas.",
    annotations: READ_ONLY_ANNOTATIONS,
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        reports_subpath: { type: "string" },
        ui_subpath: { type: "string" },
        min_coverage: { type: "number", minimum: 0, maximum: 100 },
        exclude_patterns: {
          type: "array",
          items: { type: "string", minLength: 1 },
          description:
            "Patrones glob opt-in para excluir archivos JSON auxiliares (ej. [\"*.meta.json\"]). Por defecto no se excluye ningun archivo.",
        },
      },
    },
  },
  {
    name: "validate_report_payload",
    description: "Normaliza, valida contra schema/report.v1.json y re-scrubbea en memoria un payload dado.",
    annotations: READ_ONLY_ANNOTATIONS,
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["payload"],
      properties: {
        payload: { type: "object" },
        naming_convention: { type: "string", enum: ["snake_case", "camelCase"] },
      },
    },
  },
  {
    name: "generate_integration_snippet",
    description: "Genera snippets seguros Key-Only adaptados al stack solicitado (sin escribir a disco).",
    annotations: READ_ONLY_ANNOTATIONS,
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["stack"],
      properties: {
        stack: { type: "string" },
        privacy_mode: { type: "string", enum: ["key-only", "key-only-sanitized-note"] },
        naming_convention: { type: "string", enum: ["snake_case", "camelCase"] },
        with_sidecar_example: { type: "boolean" },
      },
    },
  },
];

function asStringMap(value: unknown, field: string): Record<string, string> {
  if (value === undefined) {
    return {};
  }
  if (!isPlainObject(value)) {
    throw new McpProtocolError(JSON_RPC_ERRORS.INVALID_PARAMS, `${field} debe ser un objeto string->string.`);
  }
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(value)) {
    if (typeof v !== "string") {
      throw new McpProtocolError(JSON_RPC_ERRORS.INVALID_PARAMS, `${field}.${k} debe ser string.`);
    }
    out[k] = v;
  }
  return out;
}

function asNonEmptyStringArray(value: unknown, field: string): string[] {
  if (value === undefined) {
    return [];
  }
  if (!Array.isArray(value)) {
    throw new McpProtocolError(
      JSON_RPC_ERRORS.INVALID_PARAMS,
      `${field} debe ser un arreglo de strings no vacios.`,
    );
  }
  const out: string[] = [];
  for (let i = 0; i < value.length; i += 1) {
    const item = value[i];
    if (typeof item !== "string" || item.trim().length === 0) {
      throw new McpProtocolError(
        JSON_RPC_ERRORS.INVALID_PARAMS,
        `${field}[${i}] debe ser un string no vacio.`,
      );
    }
    out.push(item);
  }
  return out;
}

function asNamingConvention(value: unknown): NamingConvention {
  if (value === undefined) {
    return "snake_case";
  }
  if (value === "snake_case" || value === "camelCase") {
    return value;
  }
  throw new McpProtocolError(
    JSON_RPC_ERRORS.INVALID_PARAMS,
    'naming_convention debe ser "snake_case" o "camelCase".',
  );
}

function requireString(args: Record<string, unknown>, key: string): string {
  const val = args[key];
  if (typeof val !== "string" || val.length === 0) {
    throw new McpProtocolError(JSON_RPC_ERRORS.INVALID_PARAMS, `Parametro requerido "${key}" invalido.`);
  }
  return val;
}

function formatToolJson(payload: unknown): { content: Array<{ type: "text"; text: string }> } {
  return {
    content: [{ type: "text", text: JSON.stringify(payload, null, 2) }],
  };
}

export async function callMcpTool(
  ctx: McpServerContext,
  name: string,
  args: Record<string, unknown>,
): Promise<{ content: Array<{ type: "text"; text: string }>; isError?: boolean }> {
  switch (name) {
    case "detect_project_stack": {
      const targetDir =
        typeof args.subpath === "string" && args.subpath.length > 0
          ? await resolveConfinedPath(ctx.projectDirReal, args.subpath, "subpath")
          : ctx.projectDirReal;
      const detected = await detectProjectStack(targetDir, {
        confinedRootReal: ctx.projectDirReal,
      });
      return formatToolJson(detected);
    }

    case "list_reports": {
      const limit =
        typeof args.limit === "number" && Number.isInteger(args.limit) && args.limit > 0
          ? Math.min(args.limit, 200)
          : 50;
      const categoryFilter = typeof args.category === "string" ? args.category : undefined;
      const fpFilter = typeof args.fingerprint === "string" ? args.fingerprint : undefined;

      const filenames = await listSafeReportFilenames(ctx);
      const items: Array<Record<string, unknown>> = [];

      for (const filename of filenames) {
        if (items.length >= limit) {
          break;
        }
        try {
          const loaded = await readSafeReportFile(ctx, filename);
          const audited = auditReportPayload(loaded.raw, filename);
          const scrubbedObj = isPlainObject(loaded.scrubbed) ? loaded.scrubbed : {};
          const category = typeof scrubbedObj.category === "string" ? scrubbedObj.category : null;
          const fingerprint =
            typeof scrubbedObj.error_fingerprint === "string"
              ? scrubbedObj.error_fingerprint
              : null;

          if (categoryFilter && category !== categoryFilter) {
            continue;
          }
          if (fpFilter && fingerprint !== fpFilter) {
            continue;
          }

          items.push({
            filename,
            report_id: typeof scrubbedObj.report_id === "string" ? scrubbedObj.report_id : null,
            created_at: typeof scrubbedObj.created_at === "string" ? scrubbedObj.created_at : null,
            category,
            error_fingerprint: fingerprint,
            ticket_ref: scrubbedObj.ticket_ref ?? null,
            valid_schema: audited.summary.valid_schema,
            privacy_clean: audited.summary.privacy_clean,
            rescrub_redactions: loaded.redaction_count,
          });
        } catch {
          continue;
        }
      }

      return formatToolJson({ count: items.length, reports: items });
    }

    case "inspect_report": {
      const filename = requireString(args, "filename");
      const naming = asNamingConvention(args.naming_convention);
      const loaded = await readSafeReportFile(ctx, filename);
      const audited = auditReportPayload(loaded.raw, filename);
      const reportOut =
        naming === "camelCase" && isPlainObject(loaded.scrubbed)
          ? serializeReport(loaded.scrubbed as unknown as ReportV1, {
              naming_convention: "camelCase",
              transform_custom_keys: false,
            })
          : loaded.scrubbed;

      return formatToolJson({
        filename,
        naming_convention: naming,
        valid_schema: audited.summary.valid_schema,
        privacy_clean: audited.summary.privacy_clean,
        rescrub_redactions: loaded.redaction_count,
        rescrub_rules: loaded.redacted_rules,
        state_flags: isPlainObject(loaded.scrubbed) ? (loaded.scrubbed.state_flags ?? null) : null,
        findings: audited.findings,
        report: reportOut,
      });
    }

    case "build_repro_steps": {
      const filename = requireString(args, "filename");
      const loaded = await readSafeReportFile(ctx, filename);
      const validation = validateReport(loaded.scrubbed);
      if (!validation.valid) {
        return {
          isError: true,
          ...formatToolJson({
            error: "Reporte sanitizado no cumple schema/report.v1.json.",
            validation_errors: validation.errors,
          }),
        };
      }
      const plan = buildReplayPlan(loaded.scrubbed as ReportV1);
      return formatToolJson({
        filename,
        report_id: plan.report_id,
        error_fingerprint: plan.error_fingerprint,
        unresolved_count: plan.unresolved_count,
        steps: buildReproSteps(plan),
      });
    }

    case "build_replay_plan": {
      const filename = requireString(args, "filename");
      const baseUrl = requireString(args, "base_url");
      const routeParams = asStringMap(args.route_params, "route_params");
      const fixtures = asStringMap(args.fixtures, "fixtures");

      const loaded = await readSafeReportFile(ctx, filename);
      const validation = validateReport(loaded.scrubbed);
      if (!validation.valid) {
        return {
          isError: true,
          ...formatToolJson({
            error: "Reporte sanitizado no cumple schema/report.v1.json.",
            validation_errors: validation.errors,
          }),
        };
      }
      const plan = buildReplayPlan(loaded.scrubbed as ReportV1, {
        base_url: baseUrl,
        route_params: routeParams,
        fixtures,
      });
      return formatToolJson(plan);
    }

    case "export_test_snippet": {
      const filename = requireString(args, "filename");
      const framework = requireString(args, "framework");
      if (framework !== "playwright" && framework !== "cypress") {
        throw new McpProtocolError(
          JSON_RPC_ERRORS.INVALID_PARAMS,
          'framework debe ser "playwright" o "cypress".',
        );
      }
      const baseUrl = requireString(args, "base_url");
      const routeParams = asStringMap(args.route_params, "route_params");
      const fixtures = asStringMap(args.fixtures, "fixtures");
      const mode: ExportTestMode =
        args.mode === "repro" || args.mode === "regression" ? args.mode : "regression";
      const strictLocators = Boolean(args.strict_locators);

      const loaded = await readSafeReportFile(ctx, filename);
      const validation = validateReport(loaded.scrubbed);
      if (!validation.valid) {
        return {
          isError: true,
          ...formatToolJson({
            error: "Reporte sanitizado no cumple schema/report.v1.json.",
            validation_errors: validation.errors,
          }),
        };
      }

      const plan = buildReplayPlan(loaded.scrubbed as ReportV1, {
        base_url: baseUrl,
        route_params: routeParams,
        fixtures,
      });
      const code =
        framework === "playwright"
          ? exportPlaywrightTest(plan, { mode, strict_locators: strictLocators })
          : exportCypressTest(plan, { mode, strict_locators: strictLocators });

      return formatToolJson({
        filename,
        framework,
        mode,
        unresolved_count: plan.unresolved_count,
        code,
      });
    }

    case "audit_privacy_and_coverage": {
      const findings: AuditFinding[] = [];
      let reportsScanned = 0;
      let uiSummary: Record<string, unknown> | null = null;
      const minCoverage =
        typeof args.min_coverage === "number" && Number.isFinite(args.min_coverage)
          ? args.min_coverage
          : undefined;
      const excludePatterns = asNonEmptyStringArray(args.exclude_patterns, "exclude_patterns");
      const reportAuditOptions = {
        confinedRootReal: ctx.reportsDirReal,
        ...(excludePatterns.length > 0 ? { excludePatterns } : {}),
      };

      if (args.reports_subpath !== undefined) {
        if (typeof args.reports_subpath !== "string") {
          throw new McpProtocolError(JSON_RPC_ERRORS.INVALID_PARAMS, "reports_subpath debe ser string.");
        }
        const reportsTarget = await resolveConfinedPath(
          ctx.reportsDirReal,
          args.reports_subpath,
          "reports_subpath",
        );
        const res = await auditReportsPath(reportsTarget, reportAuditOptions);
        reportsScanned = res.files_scanned;
        findings.push(...res.findings);
      } else {
        const res = await auditReportsPath(ctx.reportsDirReal, reportAuditOptions);
        reportsScanned = res.files_scanned;
        findings.push(...res.findings);
      }

      if (args.ui_subpath !== undefined) {
        if (typeof args.ui_subpath !== "string") {
          throw new McpProtocolError(JSON_RPC_ERRORS.INVALID_PARAMS, "ui_subpath debe ser string.");
        }
        const uiTarget = await resolveConfinedPath(
          ctx.projectDirReal,
          args.ui_subpath,
          "ui_subpath",
        );
        const uiRes = await scanUiCoveragePath(uiTarget, {
          confinedRootReal: ctx.projectDirReal,
        });
        findings.push(...uiRes.findings);
        uiSummary = {
          files_scanned: uiRes.files_scanned,
          interactive_elements: uiRes.interactive_elements,
          covered_elements: uiRes.covered_elements,
          ignored_elements: uiRes.ignored_elements,
          coverage_pct: uiRes.coverage_pct,
          min_coverage_pct: minCoverage ?? null,
          meets_min_coverage: minCoverage === undefined ? true : uiRes.coverage_pct >= minCoverage,
        };
      }

      return formatToolJson({
        reports_files_scanned: reportsScanned,
        ui: uiSummary,
        privacy_clean: !findings.some(
          (f) => (f.category === "privacy" || f.category === "schema") && f.severity === "error",
        ),
        findings,
      });
    }

    case "validate_report_payload": {
      if (!isPlainObject(args.payload)) {
        throw new McpProtocolError(JSON_RPC_ERRORS.INVALID_PARAMS, "payload debe ser un objeto JSON.");
      }
      const naming = asNamingConvention(args.naming_convention);
      const audited = auditReportPayload(args.payload, "inline-payload");
      const normalized = normalizeReportKeys(args.payload, { transform_custom_keys: false });
      const scrubbed = new DefaultScrubberPlugin().scrub(normalized);
      const payloadOut =
        naming === "camelCase" && isPlainObject(scrubbed.value)
          ? serializeReport(scrubbed.value as unknown as ReportV1, {
              naming_convention: "camelCase",
              transform_custom_keys: false,
            })
          : scrubbed.value;

      return formatToolJson({
        valid_schema: audited.summary.valid_schema,
        privacy_clean: audited.summary.privacy_clean,
        naming_convention: naming,
        redaction_count: scrubbed.redaction_count,
        redacted_rules: scrubbed.redacted_rules,
        findings: audited.findings,
        sanitized_payload: payloadOut,
      });
    }

    case "generate_integration_snippet": {
      const stackRaw = requireString(args, "stack");
      let stack;
      try {
        stack = normalizeStackName(stackRaw);
      } catch (err) {
        throw new McpProtocolError(
          JSON_RPC_ERRORS.INVALID_PARAMS,
          err instanceof Error ? err.message : String(err),
        );
      }
      const privacyMode: PrivacyMode =
        args.privacy_mode === "key-only-sanitized-note" ? "key-only-sanitized-note" : "key-only";
      const naming = asNamingConvention(args.naming_convention);
      const withSidecar =
        typeof args.with_sidecar_example === "boolean" ? args.with_sidecar_example : undefined;

      const snippet = generateIntegrationSnippet({
        stack,
        privacy_mode: privacyMode,
        naming_convention: naming,
        ...(withSidecar !== undefined ? { with_sidecar_example: withSidecar } : {}),
      });
      return formatToolJson(snippet);
    }

    default:
      throw new McpProtocolError(JSON_RPC_ERRORS.METHOD_NOT_FOUND, `Tool desconocida: "${name}".`);
  }
}
