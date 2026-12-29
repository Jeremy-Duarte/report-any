import { escapeSingleQuoted } from "../codegen.js";
import { StrictLocatorError, type ExportTestMode, type ExportTestOptions } from "./playwright-exporter.js";
import type { ReplayPlan } from "./synthetic-fixtures.js";

export function exportCypressTest(
  plan: ReplayPlan,
  options: ExportTestOptions = {},
): string {
  const mode: ExportTestMode = options.mode ?? "regression";
  if (options.strict_locators && plan.unresolved_count > 0) {
    throw new StrictLocatorError(
      `--strict-locators fallo: ${plan.unresolved_count} paso(s) sin locator deterministico (${plan.warnings.join("; ")}).`,
    );
  }

  const lines: string[] = [
    "/**",
    ` * report_id: ${plan.report_id}`,
    ` * category: ${plan.category}`,
    ` * error_fingerprint: ${plan.error_fingerprint ?? "none"}`,
    ` * ticket_ref: ${plan.ticket_ref_id ?? "none"}`,
    ` * mode: ${mode}`,
    " * privacy: key-only synthetic fixtures (sin valores reales de usuario)",
    " */",
    `describe('${escapeSingleQuoted(`report-any ${plan.category}`)}', () => {`,
    `  it('${escapeSingleQuoted(`${mode}: ${plan.report_id.slice(0, 8)}`)}', () => {`,
  ];

  if (mode === "repro") {
    lines.push("    cy.on('uncaught:exception', () => false);");
  }

  for (const step of plan.steps) {
    if (step.kind === "navigate" && step.url) {
      lines.push(`    cy.visit('${escapeSingleQuoted(step.url)}');`);
    } else if (step.kind === "fill") {
      if (step.locator.resolved && step.locator.selector) {
        lines.push(
          `    cy.get('${escapeSingleQuoted(step.locator.selector)}').clear().type('${escapeSingleQuoted(step.synthetic_value ?? "")}');`,
        );
      } else {
        lines.push(`    // TODO: ${step.locator.todo_reason ?? step.target_key}`);
      }
    } else if (step.kind === "click") {
      if (step.locator.resolved && step.locator.selector) {
        lines.push(
          `    cy.get('${escapeSingleQuoted(step.locator.selector)}').click();`,
        );
      } else {
        lines.push(`    // TODO: ${step.locator.todo_reason ?? step.target_key}`);
      }
    } else if (step.kind === "submit") {
      if (step.locator.resolved && step.locator.selector) {
        lines.push(
          `    cy.get('${escapeSingleQuoted(step.locator.selector)}').submit();`,
        );
      } else {
        lines.push(`    // TODO: ${step.locator.todo_reason ?? step.target_key}`);
      }
    } else if (step.kind === "error_marker") {
      lines.push(`    // Punto de error original: ${step.target_key}`);
    } else if (step.kind === "note") {
      lines.push(`    // ${step.description}`);
    }
  }

  if (mode === "repro") {
    lines.push(
      `    // Modo repro: error_fingerprint esperado ${plan.error_fingerprint ?? "none"}`,
    );
  }
  lines.push("  });", "});", "");

  return lines.join("\n");
}
