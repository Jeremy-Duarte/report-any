import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import process from "node:process";
import { parseArgs, type ParseArgsConfig } from "node:util";

export const EXIT_OK = 0;
export const EXIT_ERROR = 1;
export const EXIT_PRIVACY_VIOLATION = 2;
export const EXIT_COVERAGE_BELOW_MIN = 3;

export const CLI_VERSION = "0.1.0";

export class CliError extends Error {
  public readonly exitCode: number;

  constructor(message: string, exitCode = EXIT_ERROR) {
    super(message);
    this.name = "CliError";
    this.exitCode = exitCode;
  }
}

export interface CliIo {
  stdout: (text: string) => void;
  stderr: (text: string) => void;
  stdin: NodeJS.ReadableStream;
  env: NodeJS.ProcessEnv;
  cwd: string;
}

export function createDefaultCliIo(): CliIo {
  return {
    stdout: (text: string) => {
      process.stdout.write(text);
    },
    stderr: (text: string) => {
      process.stderr.write(text);
    },
    stdin: process.stdin,
    env: process.env,
    cwd: process.cwd(),
  };
}

type CliOptionDef =
  | {
      readonly type: "string";
      readonly short?: string;
      readonly default?: string;
      readonly multiple?: boolean;
    }
  | {
      readonly type: "boolean";
      readonly short?: string;
      readonly default?: boolean;
      readonly multiple?: boolean;
    };

type CliOptionValue<D extends CliOptionDef> = D["multiple"] extends true
  ? D["type"] extends "string"
    ? string[] | undefined
    : boolean[] | undefined
  : D["type"] extends "string"
    ? D extends { readonly default: string }
      ? string
      : string | undefined
    : D extends { readonly default: boolean }
      ? boolean
      : boolean | undefined;

export interface CliParseConfig<O extends Record<string, CliOptionDef>> {
  options: O;
  allowPositionals?: boolean;
  strict?: boolean;
}

export interface CliParsedResult<O extends Record<string, CliOptionDef>> {
  values: { [K in keyof O]: CliOptionValue<O[K]> };
  positionals: string[];
}

export function parseCliArgs<const O extends Record<string, CliOptionDef>>(
  argv: readonly string[],
  config: CliParseConfig<O>,
): CliParsedResult<O> {
  try {
    return parseArgs({
      args: [...argv],
      options: config.options as NonNullable<ParseArgsConfig["options"]>,
      ...(config.allowPositionals !== undefined
        ? { allowPositionals: config.allowPositionals }
        : {}),
      ...(config.strict !== undefined ? { strict: config.strict } : {}),
    }) as unknown as CliParsedResult<O>;
  } catch (err) {
    throw new CliError(err instanceof Error ? err.message : String(err), EXIT_ERROR);
  }
}

export function parsePositiveIntFlag(raw: string | undefined, name: string): number | undefined {
  if (raw === undefined) {
    return undefined;
  }
  if (!/^\d+$/.test(raw)) {
    throw new CliError(`Flag --${name} debe ser un entero no negativo, recibido "${raw}".`, EXIT_ERROR);
  }
  const value = Number.parseInt(raw, 10);
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new CliError(`Flag --${name} debe ser un entero positivo.`, EXIT_ERROR);
  }
  return value;
}

export function parseNonNegativeIntFlag(raw: string | undefined, name: string): number | undefined {
  if (raw === undefined) {
    return undefined;
  }
  if (!/^\d+$/.test(raw)) {
    throw new CliError(`Flag --${name} debe ser un entero >= 0, recibido "${raw}".`, EXIT_ERROR);
  }
  const value = Number.parseInt(raw, 10);
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new CliError(`Flag --${name} debe ser un entero >= 0.`, EXIT_ERROR);
  }
  return value;
}

export function parseRouteParams(raw: string | undefined): Record<string, string> {
  if (raw === undefined || raw.trim().length === 0) {
    return {};
  }
  const out: Record<string, string> = {};
  for (const entry of raw.split(",")) {
    const trimmed = entry.trim();
    if (trimmed.length === 0) {
      continue;
    }
    const eqIdx = trimmed.indexOf("=");
    if (eqIdx <= 0 || eqIdx === trimmed.length - 1) {
      throw new CliError(
        `Parametro de ruta invalido "${trimmed}". Usa el formato k=v,k2=v2.`,
        EXIT_ERROR,
      );
    }
    const key = trimmed.slice(0, eqIdx).trim().replace(/^:/, "");
    const value = trimmed.slice(eqIdx + 1).trim();
    if (!/^[a-zA-Z0-9_]+$/.test(key)) {
      throw new CliError(`Nombre de parametro de ruta invalido: "${key}".`, EXIT_ERROR);
    }
    out[key] = value;
  }
  return out;
}

export async function parseFixturesFlag(
  raw: string | undefined,
  cwd: string,
): Promise<Record<string, string>> {
  if (raw === undefined || raw.trim().length === 0) {
    return {};
  }

  let jsonText = raw.trim();
  if (!jsonText.startsWith("{")) {
    const filePath = resolve(cwd, jsonText);
    try {
      jsonText = await readFile(filePath, "utf8");
    } catch (err) {
      throw new CliError(
        `No se pudo leer --fixtures desde "${filePath}": ${err instanceof Error ? err.message : String(err)}`,
        EXIT_ERROR,
      );
    }
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(jsonText);
  } catch (err) {
    throw new CliError(
      `JSON invalido en --fixtures: ${err instanceof Error ? err.message : String(err)}`,
      EXIT_ERROR,
    );
  }

  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new CliError("--fixtures debe ser un objeto JSON { \"<target_key>\": \"<valor>\" }.", EXIT_ERROR);
  }

  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(parsed)) {
    if (typeof v !== "string") {
      throw new CliError(`Fixture "${k}" debe ser string.`, EXIT_ERROR);
    }
    out[k] = v;
  }
  return out;
}

export async function readJsonFile(filePath: string): Promise<unknown> {
  let content: string;
  try {
    content = await readFile(filePath, "utf8");
  } catch (err) {
    throw new CliError(
      `No se pudo leer "${filePath}": ${err instanceof Error ? err.message : String(err)}`,
      EXIT_ERROR,
    );
  }

  try {
    return JSON.parse(content);
  } catch (err) {
    throw new CliError(
      `JSON invalido en "${filePath}": ${err instanceof Error ? err.message : String(err)}`,
      EXIT_ERROR,
    );
  }
}

export function isSubpathInside(baseReal: string, candidateReal: string): boolean {
  if (candidateReal === baseReal) {
    return true;
  }
  const normalizedBase = baseReal.endsWith("/") ? baseReal : `${baseReal}/`;
  return candidateReal.startsWith(normalizedBase);
}
