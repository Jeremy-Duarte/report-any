import { lstat, readdir, readFile, realpath } from "node:fs/promises";
import { extname, isAbsolute, join, resolve } from "node:path";
import { DefaultScrubberPlugin, normalizeReportKeys } from "@report-any/core";
import { isSubpathInside } from "../args.js";
import { readAiPlaybooksBundle, readEmbeddedAsset } from "../assets.js";
import { JSON_RPC_ERRORS, McpProtocolError } from "./protocol.js";

export interface McpServerContext {
  reportsDir: string;
  reportsDirReal: string;
  projectDir: string;
  projectDirReal: string;
}

export interface McpResourceDescriptor {
  uri: string;
  name: string;
  description: string;
  mimeType: string;
}

export interface McpResourceTemplateDescriptor {
  uriTemplate: string;
  name: string;
  description: string;
  mimeType: string;
}

export const STATIC_RESOURCES: readonly McpResourceDescriptor[] = [
  {
    uri: "report-any://schema/report.v1.json",
    name: "Report v1 JSON Schema",
    description: "Contrato JSON Schema Draft 2020-12 en 100% snake_case.",
    mimeType: "application/json",
  },
  {
    uri: "report-any://docs/privacy-model",
    name: "Privacy Model",
    description: "Modelo formal de privacidad en 3 capas, Luhn, HMAC y seudonimizacion.",
    mimeType: "text/markdown",
  },
  {
    uri: "report-any://docs/integration-guide",
    name: "Integration Guide",
    description: "Guia resumida multi-stack de integracion Key-Only.",
    mimeType: "text/markdown",
  },
  {
    uri: "report-any://docs/llms.txt",
    name: "llms.txt",
    description: "Indice compacto de contexto IA para report-any.",
    mimeType: "text/plain",
  },
  {
    uri: "report-any://docs/ai-playbooks",
    name: "AI Playbooks",
    description: "Configuracion MCP y playbooks de integracion y triage/replay.",
    mimeType: "text/markdown",
  },
];

export const RESOURCE_TEMPLATES: readonly McpResourceTemplateDescriptor[] = [
  {
    uriTemplate: "report-any://reports/{filename}",
    name: "Sanitized Report File",
    description: "Reporte JSON especifico dentro de --reports-dir, normalizado y re-scrubbeado en memoria.",
    mimeType: "application/json",
  },
];

export function assertSafeRelativeInput(raw: string, label: string): string {
  if (raw.length === 0 || raw.includes("\0")) {
    throw new McpProtocolError(JSON_RPC_ERRORS.INVALID_PARAMS, `${label} invalido.`);
  }
  let decoded = raw;
  try {
    decoded = decodeURIComponent(raw);
  } catch {
    throw new McpProtocolError(JSON_RPC_ERRORS.INVALID_PARAMS, `${label} con encoding invalido.`);
  }
  if (
    decoded.includes("\0") ||
    decoded.includes("\\") ||
    isAbsolute(decoded) ||
    decoded.split("/").some((seg) => seg === "..")
  ) {
    throw new McpProtocolError(
      JSON_RPC_ERRORS.INVALID_PARAMS,
      `Path traversal bloqueado en ${label}.`,
    );
  }
  return decoded;
}

export async function resolveConfinedPath(
  baseDirReal: string,
  relativeInput: string,
  label: string,
): Promise<string> {
  const safeRel = assertSafeRelativeInput(relativeInput, label);
  const candidate = resolve(baseDirReal, safeRel);
  if (!isSubpathInside(baseDirReal, candidate)) {
    throw new McpProtocolError(
      JSON_RPC_ERRORS.INVALID_PARAMS,
      `Ruta fuera del directorio confinado en ${label}.`,
    );
  }

  let realCandidate: string;
  try {
    realCandidate = await realpath(candidate);
  } catch {
    throw new McpProtocolError(
      JSON_RPC_ERRORS.INVALID_PARAMS,
      `Archivo o directorio no encontrado en ${label}: "${safeRel}".`,
    );
  }

  if (!isSubpathInside(baseDirReal, realCandidate)) {
    throw new McpProtocolError(
      JSON_RPC_ERRORS.INVALID_PARAMS,
      `Symlink fuera del directorio confinado bloqueado en ${label}.`,
    );
  }

  return realCandidate;
}

export async function readSafeReportFile(
  ctx: McpServerContext,
  filename: string,
): Promise<{ path: string; raw: unknown; normalized: unknown; scrubbed: unknown; redaction_count: number; redacted_rules: readonly string[] }> {
  const safeFilename = assertSafeRelativeInput(filename, "filename");
  if (safeFilename.includes("/")) {
    throw new McpProtocolError(
      JSON_RPC_ERRORS.INVALID_PARAMS,
      'El parametro filename debe ser un nombre de archivo dentro de --reports-dir sin subrutas "/".',
    );
  }

  const realPath = await resolveConfinedPath(ctx.reportsDirReal, safeFilename, "filename");
  const info = await lstat(realPath);
  if (!info.isFile() || extname(realPath).toLowerCase() !== ".json") {
    throw new McpProtocolError(
      JSON_RPC_ERRORS.INVALID_PARAMS,
      `El recurso "${safeFilename}" no es un archivo JSON regular.`,
    );
  }

  let raw: unknown;
  try {
    const content = await readFile(realPath, "utf8");
    raw = JSON.parse(content);
  } catch {
    throw new McpProtocolError(
      JSON_RPC_ERRORS.INVALID_PARAMS,
      `JSON invalido en "${safeFilename}".`,
    );
  }

  const normalized = normalizeReportKeys(raw, { transform_custom_keys: false });
  const scrubber = new DefaultScrubberPlugin();
  const scrubbedResult = scrubber.scrub(normalized);

  return {
    path: realPath,
    raw,
    normalized,
    scrubbed: scrubbedResult.value,
    redaction_count: scrubbedResult.redaction_count,
    redacted_rules: scrubbedResult.redacted_rules,
  };
}

export async function listSafeReportFilenames(ctx: McpServerContext): Promise<string[]> {
  let entries;
  try {
    entries = await readdir(ctx.reportsDirReal, { withFileTypes: true });
  } catch {
    return [];
  }

  const filenames: string[] = [];
  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    if (!entry.name.toLowerCase().endsWith(".json")) {
      continue;
    }
    try {
      const candidate = join(ctx.reportsDirReal, entry.name);
      const realCandidate = await realpath(candidate);
      if (!isSubpathInside(ctx.reportsDirReal, realCandidate)) {
        continue;
      }
      const info = await lstat(realCandidate);
      if (info.isFile()) {
        filenames.push(entry.name);
      }
    } catch {
      continue;
    }
  }
  return filenames;
}

export async function listMcpResources(
  ctx: McpServerContext,
): Promise<{ resources: McpResourceDescriptor[] }> {
  const reportFiles = await listSafeReportFilenames(ctx);
  const dynamicEntries: McpResourceDescriptor[] = reportFiles.map((name) => ({
    uri: `report-any://reports/${encodeURIComponent(name)}`,
    name: `Report: ${name}`,
    description: `Reporte validado y re-scrubbeado (${name}).`,
    mimeType: "application/json",
  }));

  return {
    resources: [...STATIC_RESOURCES, ...dynamicEntries],
  };
}

export async function readMcpResource(
  ctx: McpServerContext,
  uri: string,
): Promise<{ contents: Array<{ uri: string; mimeType: string; text: string }> }> {
  if (uri === "report-any://schema/report.v1.json") {
    return {
      contents: [{ uri, mimeType: "application/json", text: readEmbeddedAsset("schema") }],
    };
  }
  if (uri === "report-any://docs/privacy-model") {
    return {
      contents: [{ uri, mimeType: "text/markdown", text: readEmbeddedAsset("privacy-model") }],
    };
  }
  if (uri === "report-any://docs/integration-guide") {
    return {
      contents: [
        { uri, mimeType: "text/markdown", text: readEmbeddedAsset("integration-guide") },
      ],
    };
  }
  if (uri === "report-any://docs/llms.txt") {
    return {
      contents: [{ uri, mimeType: "text/plain", text: readEmbeddedAsset("llms") }],
    };
  }
  if (uri === "report-any://docs/ai-playbooks") {
    return {
      contents: [{ uri, mimeType: "text/markdown", text: readAiPlaybooksBundle() }],
    };
  }

  const reportPrefix = "report-any://reports/";
  if (uri.startsWith(reportPrefix)) {
    const rawName = uri.slice(reportPrefix.length);
    if (rawName.length === 0) {
      throw new McpProtocolError(JSON_RPC_ERRORS.INVALID_PARAMS, "Falta filename en URI de reporte.");
    }
    const loaded = await readSafeReportFile(ctx, rawName);
    return {
      contents: [
        {
          uri,
          mimeType: "application/json",
          text: JSON.stringify(loaded.scrubbed, null, 2),
        },
      ],
    };
  }

  throw new McpProtocolError(JSON_RPC_ERRORS.INVALID_PARAMS, `Resource URI no soportada: "${uri}".`);
}
