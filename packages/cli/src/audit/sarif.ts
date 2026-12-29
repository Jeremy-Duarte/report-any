import { isAbsolute, relative, sep } from "node:path";
import { CLI_VERSION } from "../args.js";
import type { AuditFinding } from "./privacy-auditor.js";

interface SarifRule {
  id: string;
  shortDescription: { text: string };
  defaultConfiguration: { level: "error" | "warning" | "note" };
}

const RULE_DESCRIPTIONS: Readonly<Record<string, { text: string; level: "error" | "warning" | "note" }>> = {
  "privacy-leak": {
    text: "Se detecto una fuga de privacidad, clave prohibida o valor sensible en un reporte.",
    level: "error",
  },
  "schema-violation": {
    text: "El reporte no cumple el contrato canonico schema/report.v1.json.",
    level: "error",
  },
  "unsafe-dynamic-ra-key": {
    text: "Atributo data-ra-key dinamico o interpolado prohibido por riesgo de fuga PII.",
    level: "error",
  },
  "invalid-ra-key": {
    text: "El atributo data-ra-key no cumple el patron SemanticKey.",
    level: "error",
  },
  "missing-ra-key": {
    text: "Elemento interactivo sin data-ra-key, sin data-ra-ignore y fuera de allowlist.",
    level: "warning",
  },
  "anonymous-target": {
    text: "Breadcrumb con target_source anonymous que reduce la reproducibilidad.",
    level: "warning",
  },
  "non-report-json-hint": {
    text: "Archivo JSON sin schema_version ni report_id; aislar o excluir con --exclude si es auxiliar.",
    level: "note",
  },
};

function toSarifUri(filePath: string, baseDir: string): string {
  const normalized = isAbsolute(filePath) ? relative(baseDir, filePath) : filePath;
  const posix = normalized.split(sep).join("/");
  return posix.length > 0 ? posix : filePath.split(sep).join("/");
}

export function formatSarifReport(
  findings: readonly AuditFinding[],
  baseDir: string,
): Record<string, unknown> {
  const ruleIds = new Set<string>();
  for (const finding of findings) {
    ruleIds.add(finding.rule_id);
  }

  const rules: SarifRule[] = Array.from(ruleIds)
    .sort()
    .map((id) => {
      const meta = RULE_DESCRIPTIONS[id] ?? {
        text: `Hallazgo report-any: ${id}`,
        level: "warning" as const,
      };
      return {
        id,
        shortDescription: { text: meta.text },
        defaultConfiguration: { level: meta.level },
      };
    });

  const results = findings.map((finding) => {
    const physicalLocation: Record<string, unknown> = {
      artifactLocation: {
        uri: toSarifUri(finding.file, baseDir),
      },
    };
    if (finding.line !== undefined && finding.line >= 1) {
      physicalLocation.region = {
        startLine: finding.line,
        ...(finding.column !== undefined && finding.column >= 1
          ? { startColumn: finding.column }
          : {}),
      };
    }

    return {
      ruleId: finding.rule_id,
      level: finding.severity,
      message: { text: finding.message },
      locations: [{ physicalLocation }],
    };
  });

  return {
    $schema: "https://json.schemastore.org/sarif-2.1.0.json",
    version: "2.1.0",
    runs: [
      {
        tool: {
          driver: {
            name: "report-any",
            version: CLI_VERSION,
            informationUri: "https://github.com/Jeremy-Duarte/report-any",
            rules,
          },
        },
        results,
      },
    ],
  };
}
