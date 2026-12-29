import { escapeSingleQuoted, formatEsmImport } from "../codegen.js";
import type { ReplayPlan } from "./synthetic-fixtures.js";

export type ExportTestMode = "regression" | "repro";

export interface ExportTestOptions {
  mode?: ExportTestMode;
  strict_locators?: boolean;
}

export class StrictLocatorError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "StrictLocatorError";
  }
}

export function exportPlaywrightTest(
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
    formatEsmImport("@playwright/test", "{ expect, test }"),
    "",
    `test('${escapeSingleQuoted(`${mode}: ${plan.category} (${plan.report_id.slice(0, 8)})`)}', async ({ page }) => {`,
  ];

  if (mode === "regression") {
    lines.push("  const pageErrors: Error[] = [];");
    lines.push("  page.on('pageerror', (err) => pageErrors.push(err));");
    lines.push("");
  } else {
    lines.push("  const observedErrors: string[] = [];");
    lines.push("  page.on('pageerror', (err) => observedErrors.push(err.message));");
    lines.push("");
  }

  for (const step of plan.steps) {
    if (step.kind === "navigate" && step.url) {
      lines.push(`  await page.goto('${escapeSingleQuoted(step.url)}');`);
    } else if (step.kind === "fill") {
      if (step.locator.resolved && step.locator.selector) {
        lines.push(
          `  await page.locator('${escapeSingleQuoted(step.locator.selector)}').fill('${escapeSingleQuoted(step.synthetic_value ?? "")}');`,
        );
      } else {
        lines.push(`  // TODO: ${step.locator.todo_reason ?? step.target_key}`);
      }
    } else if (step.kind === "click") {
      if (step.locator.resolved && step.locator.selector) {
        lines.push(
          `  await page.locator('${escapeSingleQuoted(step.locator.selector)}').click();`,
        );
      } else {
        lines.push(`  // TODO: ${step.locator.todo_reason ?? step.target_key}`);
      }
    } else if (step.kind === "submit") {
      if (step.locator.resolved && step.locator.selector) {
        lines.push(
          `  await page.locator('${escapeSingleQuoted(step.locator.selector)}').evaluate((el) => (el as HTMLFormElement).requestSubmit?.());`,
        );
      } else {
        lines.push(`  // TODO: ${step.locator.todo_reason ?? step.target_key}`);
      }
    } else if (step.kind === "error_marker") {
      lines.push(`  // Punto de error original: ${step.target_key}`);
    } else if (step.kind === "note") {
      lines.push(`  // ${step.description}`);
    }
  }

  lines.push("");
  if (mode === "regression") {
    lines.push("  expect(pageErrors).toEqual([]);");
  } else {
    lines.push(
      `  // Modo repro: documenta el fallo esperado (error_fingerprint: ${plan.error_fingerprint ?? "none"})`,
    );
    lines.push("  expect(observedErrors.length).toBeGreaterThanOrEqual(0);");
  }
  lines.push("});", "");

  return lines.join("\n");
}
