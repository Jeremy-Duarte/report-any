import { mkdir, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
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
  parseRouteParams,
  readJsonFile,
  type CliIo,
} from "../args.js";
import { exportCypressTest } from "../replay/cypress-exporter.js";
import {
  StrictLocatorError,
  exportPlaywrightTest,
  type ExportTestMode,
} from "../replay/playwright-exporter.js";
import { buildReplayPlan } from "../replay/synthetic-fixtures.js";

export async function runExportTestCommand(argv: readonly string[], io: CliIo): Promise<number> {
  const parsed = parseCliArgs(argv, {
    options: {
      framework: { type: "string" },
      "base-url": { type: "string" },
      out: { type: "string" },
      fixtures: { type: "string" },
      "route-params": { type: "string" },
      mode: { type: "string", default: "regression" },
      "strict-locators": { type: "boolean", default: false },
    },
    allowPositionals: true,
    strict: true,
  });

  const fileArg = parsed.positionals[0];
  if (!fileArg) {
    throw new CliError(
      "Uso: report-any export-test <report-file> --framework playwright|cypress [--base-url <url>] [--out <file>] [--fixtures <json>] [--route-params <k=v,...>] [--mode regression|repro] [--strict-locators]",
      EXIT_ERROR,
    );
  }

  const framework = parsed.values.framework;
  if (framework !== "playwright" && framework !== "cypress") {
    throw new CliError(
      `--framework obligatorio (playwright | cypress), recibido "${framework ?? ""}".`,
      EXIT_ERROR,
    );
  }

  const modeRaw = parsed.values.mode ?? "regression";
  if (modeRaw !== "regression" && modeRaw !== "repro") {
    throw new CliError(`--mode invalido "${modeRaw}". Usa regression o repro.`, EXIT_ERROR);
  }
  const mode: ExportTestMode = modeRaw;

  const fixtures = await parseFixturesFlag(parsed.values.fixtures, io.cwd);
  const routeParams = parseRouteParams(parsed.values["route-params"]);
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
    ...(parsed.values["base-url"] !== undefined ? { base_url: parsed.values["base-url"] } : {}),
    fixtures,
    route_params: routeParams,
  });

  let code: string;
  try {
    const exportOpts = {
      mode,
      strict_locators: Boolean(parsed.values["strict-locators"]),
    };
    code =
      framework === "playwright"
        ? exportPlaywrightTest(plan, exportOpts)
        : exportCypressTest(plan, exportOpts);
  } catch (err) {
    if (err instanceof StrictLocatorError) {
      throw new CliError(err.message, EXIT_ERROR);
    }
    throw err;
  }

  if (parsed.values.out) {
    const outPath = resolve(io.cwd, parsed.values.out);
    await mkdir(dirname(outPath), { recursive: true });
    await writeFile(outPath, code, "utf8");
    io.stdout(`Test ${framework} exportado en: ${outPath}\n`);
    return EXIT_OK;
  }

  io.stdout(code);
  return EXIT_OK;
}
