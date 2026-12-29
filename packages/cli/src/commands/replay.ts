import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
  DefaultScrubberPlugin,
  normalizeReportKeys,
  validateReport,
  type ReportV1,
} from "@report-any/core";
import {
  CliError,
  EXIT_ERROR,
  EXIT_OK,
  parseCliArgs,
  parseFixturesFlag,
  parseNonNegativeIntFlag,
  parsePositiveIntFlag,
  parseRouteParams,
  readJsonFile,
  type CliIo,
} from "../args.js";
import { runCdpReplay } from "../replay/cdp-driver.js";
import { exportPlaywrightTest } from "../replay/playwright-exporter.js";
import { buildReplayPlan, buildReproSteps, type ReplayPlan } from "../replay/synthetic-fixtures.js";

function runPlaywrightRunner(
  plan: ReplayPlan,
  options: { cwd: string; headed: boolean; timeoutMs: number; expectError: boolean },
): Promise<number> {
  return (async () => {
    const tempDir = await mkdtemp(join(tmpdir(), "report-any-pw-"));
    try {
      const specPath = join(tempDir, "repro.spec.ts");
      const code = exportPlaywrightTest(plan, {
        mode: options.expectError ? "repro" : "regression",
      });
      await writeFile(specPath, code, "utf8");

      const localBin = join(options.cwd, "node_modules", ".bin", "playwright");
      const cmd = existsSync(localBin) ? localBin : "npx";
      const args = existsSync(localBin)
        ? ["test", specPath, `--timeout=${options.timeoutMs}`]
        : ["--no-install", "playwright", "test", specPath, `--timeout=${options.timeoutMs}`];
      if (options.headed) {
        args.push("--headed");
      }

      return await new Promise<number>((resolveExit, rejectExit) => {
        const child = spawn(cmd, args, {
          cwd: options.cwd,
          stdio: "inherit",
        });
        child.on("error", rejectExit);
        child.on("close", (status) => resolveExit(status ?? EXIT_ERROR));
      });
    } finally {
      await rm(tempDir, { recursive: true, force: true });
    }
  })();
}

export async function runReplayCommand(argv: readonly string[], io: CliIo): Promise<number> {
  const parsed = parseCliArgs(argv, {
    options: {
      "base-url": { type: "string" },
      driver: { type: "string", default: "dry-run" },
      fixtures: { type: "string" },
      "route-params": { type: "string" },
      "cdp-url": { type: "string" },
      headed: { type: "boolean", default: false },
      "slow-mo": { type: "string" },
      "timeout-ms": { type: "string" },
      "expect-error": { type: "boolean", default: false },
      format: { type: "string", default: "human" },
    },
    allowPositionals: true,
    strict: true,
  });

  const fileArg = parsed.positionals[0];
  if (!fileArg) {
    throw new CliError(
      "Uso: report-any replay <report-file> --base-url <url> [--driver dry-run|cdp|playwright] [--fixtures <json>] [--route-params <k=v,...>] [--cdp-url <ws-or-http-url>] [--headed] [--slow-mo <ms>] [--timeout-ms <ms>] [--expect-error]",
      EXIT_ERROR,
    );
  }

  const baseUrl = parsed.values["base-url"];
  if (!baseUrl) {
    throw new CliError("El flag --base-url <url> es obligatorio.", EXIT_ERROR);
  }

  const driver = parsed.values.driver ?? "dry-run";
  if (driver !== "dry-run" && driver !== "cdp" && driver !== "playwright") {
    throw new CliError(`--driver invalido "${driver}". Usa dry-run, cdp o playwright.`, EXIT_ERROR);
  }

  const format = parsed.values.format ?? "human";
  if (format !== "human" && format !== "json") {
    throw new CliError(`Formato invalido "${format}". Usa human o json.`, EXIT_ERROR);
  }

  const fixtures = await parseFixturesFlag(parsed.values.fixtures, io.cwd);
  const routeParams = parseRouteParams(parsed.values["route-params"]);
  const slowMoMs = parseNonNegativeIntFlag(parsed.values["slow-mo"], "slow-mo") ?? 0;
  const timeoutMs = parsePositiveIntFlag(parsed.values["timeout-ms"], "timeout-ms") ?? 15_000;
  const expectError = Boolean(parsed.values["expect-error"]);

  const filePath = resolve(io.cwd, fileArg);
  const rawPayload = await readJsonFile(filePath);
  const normalized = normalizeReportKeys(rawPayload, { transform_custom_keys: false });
  const validation = validateReport(normalized);
  if (!validation.valid) {
    const details = validation.errors.map((e) => `${e.path}: ${e.message}`).join("; ");
    throw new CliError(`Reporte invalido: ${details}`, EXIT_ERROR);
  }

  const cleanedReport = new DefaultScrubberPlugin().scrub(normalized as ReportV1).value;
  const plan = buildReplayPlan(cleanedReport, {
    base_url: baseUrl,
    fixtures,
    route_params: routeParams,
  });

  if (driver === "dry-run") {
    const reproSteps = buildReproSteps(plan);
    if (format === "json") {
      io.stdout(`${JSON.stringify({ driver: "dry-run", ok: true, plan, repro_steps: reproSteps }, null, 2)}\n`);
    } else {
      const lines = [
        `report-any replay (dry-run)`,
        `report_id: ${plan.report_id}`,
        `error_fingerprint: ${plan.error_fingerprint ?? "(ninguno)"}`,
        `base_url: ${baseUrl}`,
        `Pasos (${plan.steps.length}, sin locator: ${plan.unresolved_count}):`,
        ...reproSteps.map((s) => `  ${s}`),
      ];
      if (plan.warnings.length > 0) {
        lines.push("Advertencias:", ...plan.warnings.map((w) => `  - ${w}`));
      }
      io.stdout(`${lines.join("\n")}\n`);
    }
    return EXIT_OK;
  }

  if (driver === "cdp") {
    const cdpUrl = parsed.values["cdp-url"];
    if (!cdpUrl) {
      throw new CliError("El driver cdp requiere --cdp-url <ws-or-http-url>.", EXIT_ERROR);
    }

    let cdpResult;
    try {
      cdpResult = await runCdpReplay(plan, {
        cdp_url: cdpUrl,
        timeout_ms: timeoutMs,
        slow_mo_ms: slowMoMs,
        expect_error: expectError,
      });
    } catch (err) {
      throw new CliError(
        `Fallo replay CDP: ${err instanceof Error ? err.message : String(err)}`,
        EXIT_ERROR,
      );
    }

    if (format === "json") {
      io.stdout(`${JSON.stringify({ driver: "cdp", ...cdpResult, plan }, null, 2)}\n`);
    } else {
      io.stdout(
        [
          `report-any replay (cdp): ${cdpResult.ok ? "OK" : "FALLO"}`,
          `ws_url: ${cdpResult.ws_url}`,
          `pasos ejecutados: ${cdpResult.executed_steps}, omitidos: ${cdpResult.skipped_steps}`,
          `excepciones observadas: ${cdpResult.exceptions.length}`,
          `error_fingerprint esperado: ${cdpResult.expected_fingerprint ?? "(ninguno)"}`,
          `fingerprint coincidente: ${cdpResult.fingerprint_matched ? "SI" : "NO"}`,
          "",
        ].join("\n"),
      );
    }
    return cdpResult.ok ? EXIT_OK : EXIT_ERROR;
  }

  try {
    const exit = await runPlaywrightRunner(plan, {
      cwd: io.cwd,
      headed: Boolean(parsed.values.headed),
      timeoutMs,
      expectError,
    });
    return exit === 0 ? EXIT_OK : EXIT_ERROR;
  } catch (err) {
    throw new CliError(
      `No se pudo ejecutar Playwright del proyecto consumidor: ${err instanceof Error ? err.message : String(err)}`,
      EXIT_ERROR,
    );
  }
}
