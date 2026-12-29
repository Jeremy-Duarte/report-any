import { resolve } from "node:path";
import {
  DefaultScrubberPlugin,
  HttpWebhookTransport,
  normalizeReportKeys,
  serializeReport,
  validateReport,
  type NamingConvention,
  type ReportV1,
} from "@report-any/core";
import {
  CliError,
  EXIT_ERROR,
  EXIT_OK,
  parseCliArgs,
  parsePositiveIntFlag,
  readJsonFile,
  type CliIo,
} from "../args.js";

function rejectPlaintextHmacSecret(argv: readonly string[]): void {
  for (const token of argv) {
    if (token === "--") {
      break;
    }
    if (token === "--hmac-secret" || token.startsWith("--hmac-secret=")) {
      throw new CliError(
        "Seguridad: no se permite --hmac-secret en texto plano en la linea de comandos. Usa --hmac-secret-env <VAR> para leer el secreto desde una variable de entorno.",
        EXIT_ERROR,
      );
    }
  }
}

export async function runSendCommand(argv: readonly string[], io: CliIo): Promise<number> {
  // Security invariant: reject plaintext HMAC secrets before parsing anything.
  rejectPlaintextHmacSecret(argv);

  const parsed = parseCliArgs(argv, {
    options: {
      endpoint: { type: "string" },
      "hmac-secret-env": { type: "string" },
      "key-id": { type: "string" },
      "naming-convention": { type: "string", default: "snake_case" },
      "timeout-ms": { type: "string" },
      "dry-run": { type: "boolean", default: false },
      format: { type: "string", default: "human" },
    },
    allowPositionals: true,
    strict: true,
  });

  const fileArg = parsed.positionals[0];
  if (!fileArg) {
    throw new CliError(
      "Uso: report-any send <file> --endpoint <url> [--hmac-secret-env <VAR>] [--key-id <id>] [--naming-convention snake_case|camelCase] [--timeout-ms <ms>] [--dry-run]",
      EXIT_ERROR,
    );
  }

  const endpoint = parsed.values.endpoint;
  if (!endpoint) {
    throw new CliError("El flag --endpoint <url> es obligatorio.", EXIT_ERROR);
  }

  const format = parsed.values.format ?? "human";
  if (format !== "human" && format !== "json") {
    throw new CliError(`Formato invalido "${format}". Usa human o json.`, EXIT_ERROR);
  }

  const namingRaw = parsed.values["naming-convention"] ?? "snake_case";
  if (namingRaw !== "snake_case" && namingRaw !== "camelCase") {
    throw new CliError(
      `--naming-convention invalido: "${namingRaw}". Usa snake_case o camelCase.`,
      EXIT_ERROR,
    );
  }
  const namingConvention: NamingConvention = namingRaw;
  const timeoutMs = parsePositiveIntFlag(parsed.values["timeout-ms"], "timeout-ms") ?? 10_000;
  const dryRun = Boolean(parsed.values["dry-run"]);

  const secretEnvName = parsed.values["hmac-secret-env"];
  let hmacSecret: string | undefined;
  if (secretEnvName !== undefined) {
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(secretEnvName)) {
      throw new CliError(`Nombre de variable de entorno invalido: "${secretEnvName}".`, EXIT_ERROR);
    }
    const envVal = io.env[secretEnvName];
    if (!envVal || envVal.length === 0) {
      throw new CliError(
        `La variable de entorno "${secretEnvName}" indicada en --hmac-secret-env no esta definida o esta vacia.`,
        EXIT_ERROR,
      );
    }
    hmacSecret = envVal;
  }

  const filePath = resolve(io.cwd, fileArg);
  const rawPayload = await readJsonFile(filePath);
  const normalized = normalizeReportKeys(rawPayload, { transform_custom_keys: false });

  const initialValidation = validateReport(normalized);
  if (!initialValidation.valid) {
    const details = initialValidation.errors.map((e) => `${e.path}: ${e.message}`).join("; ");
    throw new CliError(`Reporte invalido contra schema/report.v1.json: ${details}`, EXIT_ERROR);
  }

  // Fail-closed re-scrubbing barrier before transport.
  const scrubber = new DefaultScrubberPlugin();
  const scrubbed = scrubber.scrub(normalized as ReportV1);
  const mergedRules = Array.from(
    new Set([...(scrubbed.value.privacy.redacted_rules ?? []), ...scrubbed.redacted_rules]),
  );
  const cleanedReport: ReportV1 = {
    ...scrubbed.value,
    privacy: {
      ...scrubbed.value.privacy,
      redaction_count: scrubbed.value.privacy.redaction_count + scrubbed.redaction_count,
      ...(mergedRules.length > 0 ? { redacted_rules: mergedRules } : {}),
    },
  };

  const finalValidation = validateReport(cleanedReport);
  if (!finalValidation.valid) {
    const details = finalValidation.errors.map((e) => `${e.path}: ${e.message}`).join("; ");
    throw new CliError(`El reporte re-scrubbeado no cumple el esquema: ${details}`, EXIT_ERROR);
  }

  const serializedPayload = serializeReport(cleanedReport, {
    naming_convention: namingConvention,
    transform_custom_keys: false,
  });

  if (dryRun) {
    if (format === "json") {
      io.stdout(
        `${JSON.stringify(
          {
            dry_run: true,
            endpoint,
            naming_convention: namingConvention,
            hmac_enabled: hmacSecret !== undefined,
            key_id: parsed.values["key-id"] ?? null,
            rescrub_redactions: scrubbed.redaction_count,
            payload: serializedPayload,
          },
          null,
          2,
        )}\n`,
      );
    } else {
      io.stdout(
        [
          `report-any send (dry-run)`,
          `Endpoint: ${endpoint}`,
          `report_id: ${cleanedReport.report_id}`,
          `naming_convention: ${namingConvention}`,
          `HMAC: ${hmacSecret !== undefined ? `habilitado (env: ${secretEnvName})` : "deshabilitado"}`,
          `Redacciones adicionales aplicadas: ${scrubbed.redaction_count}`,
          JSON.stringify(serializedPayload, null, 2),
          "",
        ].join("\n"),
      );
    }
    return EXIT_OK;
  }

  const keyId = parsed.values["key-id"];
  let transport: HttpWebhookTransport;
  try {
    transport = new HttpWebhookTransport({
      endpoint,
      serialization: { naming_convention: namingConvention, transform_custom_keys: false },
      timeout_ms: timeoutMs,
      ...(hmacSecret !== undefined
        ? {
            hmac: {
              secret: hmacSecret,
              ...(keyId !== undefined && keyId.length > 0 ? { key_id: keyId } : {}),
            },
          }
        : {}),
    });
  } catch (err) {
    throw new CliError(err instanceof Error ? err.message : String(err), EXIT_ERROR);
  }

  const result = await transport.send(cleanedReport, {
    idempotency_key: cleanedReport.report_id,
    attempt: 1,
    serialization: { naming_convention: namingConvention, transform_custom_keys: false },
  });

  if (format === "json") {
    io.stdout(
      `${JSON.stringify(
        {
          ok: result.ok,
          status_code: result.status_code ?? null,
          report_id: cleanedReport.report_id,
          naming_convention: namingConvention,
          hmac_enabled: hmacSecret !== undefined,
          ticket_ref: result.ticket_ref ?? null,
          error_message: result.error_message ?? null,
          rescrub_redactions: scrubbed.redaction_count,
        },
        null,
        2,
      )}\n`,
    );
  } else if (result.ok) {
    io.stdout(
      [
        `report-any send OK (${result.status_code ?? 200})`,
        `report_id: ${cleanedReport.report_id}`,
        `naming_convention: ${namingConvention}`,
        `ticket_ref: ${result.ticket_ref ? `${result.ticket_ref.provider}:${result.ticket_ref.id}` : "(ninguno)"}`,
        "",
      ].join("\n"),
    );
  } else {
    io.stderr(
      `report-any send FALLO (${result.status_code ?? "network"}): ${result.error_message ?? "error desconocido"}\n`,
    );
  }

  return result.ok ? EXIT_OK : EXIT_ERROR;
}
