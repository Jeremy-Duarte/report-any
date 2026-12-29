import { realpath } from "node:fs/promises";
import { resolve } from "node:path";
import { createInterface } from "node:readline";
import { CLI_VERSION, type CliIo } from "../args.js";
import {
  JSON_RPC_ERRORS,
  MCP_PROTOCOL_VERSION,
  McpProtocolError,
  makeJsonRpcError,
  makeJsonRpcSuccess,
  parseJsonRpcLine,
  type JsonRpcRequest,
  type JsonRpcResponse,
} from "./protocol.js";
import {
  RESOURCE_TEMPLATES,
  listMcpResources,
  readMcpResource,
  type McpServerContext,
} from "./resources.js";
import { MCP_TOOLS, callMcpTool } from "./tools.js";

export interface McpServerOptions {
  reports_dir: string;
  project_dir: string;
}

export async function createMcpContext(options: McpServerOptions): Promise<McpServerContext> {
  const reportsDir = resolve(options.reports_dir);
  const projectDir = resolve(options.project_dir);
  const reportsDirReal = await realpath(reportsDir);
  const projectDirReal = await realpath(projectDir);
  return {
    reportsDir,
    reportsDirReal,
    projectDir,
    projectDirReal,
  };
}

export async function handleMcpRequest(
  ctx: McpServerContext,
  request: JsonRpcRequest,
): Promise<JsonRpcResponse | null> {
  const isNotification = request.id === undefined;
  const id = request.id ?? null;

  try {
    switch (request.method) {
      case "initialize": {
        const result = {
          protocolVersion: MCP_PROTOCOL_VERSION,
          capabilities: {
            tools: { listChanged: false },
            resources: { subscribe: false, listChanged: false },
          },
          serverInfo: {
            name: "report-any-mcp",
            version: CLI_VERSION,
          },
        };
        return isNotification ? null : makeJsonRpcSuccess(id, result);
      }

      case "notifications/initialized":
        return null;

      case "ping":
        return isNotification ? null : makeJsonRpcSuccess(id, {});

      case "tools/list":
        return isNotification ? null : makeJsonRpcSuccess(id, { tools: MCP_TOOLS });

      case "tools/call": {
        const params = request.params ?? {};
        const name = params.name;
        if (typeof name !== "string" || name.length === 0) {
          throw new McpProtocolError(JSON_RPC_ERRORS.INVALID_PARAMS, 'tools/call requiere "name".');
        }
        const toolArgs =
          params.arguments && typeof params.arguments === "object" && !Array.isArray(params.arguments)
            ? (params.arguments as Record<string, unknown>)
            : {};
        const result = await callMcpTool(ctx, name, toolArgs);
        return isNotification ? null : makeJsonRpcSuccess(id, result);
      }

      case "resources/list": {
        const result = await listMcpResources(ctx);
        return isNotification ? null : makeJsonRpcSuccess(id, result);
      }

      case "resources/templates/list":
        return isNotification
          ? null
          : makeJsonRpcSuccess(id, { resourceTemplates: RESOURCE_TEMPLATES });

      case "resources/read": {
        const params = request.params ?? {};
        const uri = params.uri;
        if (typeof uri !== "string" || uri.length === 0) {
          throw new McpProtocolError(JSON_RPC_ERRORS.INVALID_PARAMS, 'resources/read requiere "uri".');
        }
        const result = await readMcpResource(ctx, uri);
        return isNotification ? null : makeJsonRpcSuccess(id, result);
      }

      default:
        if (isNotification) {
          return null;
        }
        return makeJsonRpcError(
          id,
          JSON_RPC_ERRORS.METHOD_NOT_FOUND,
          `Metodo no soportado: "${request.method}".`,
        );
    }
  } catch (err) {
    if (isNotification) {
      return null;
    }
    if (err instanceof McpProtocolError) {
      return makeJsonRpcError(id, err.code, err.message);
    }
    return makeJsonRpcError(
      id,
      JSON_RPC_ERRORS.INTERNAL_ERROR,
      err instanceof Error ? err.message : String(err),
    );
  }
}

export async function runMcpStdioServer(
  options: McpServerOptions,
  io: CliIo,
): Promise<void> {
  const ctx = await createMcpContext(options);
  io.stderr(
    `[report-any-mcp] iniciado en modo read-only (reports=${ctx.reportsDirReal}, project=${ctx.projectDirReal})\n`,
  );

  const rl = createInterface({
    input: io.stdin,
    crlfDelay: Infinity,
  });

  // Process sequentially so stdout NDJSON responses remain ordered and uncorrupted.
  for await (const rawLine of rl) {
    const trimmed = rawLine.trim();
    if (trimmed.length === 0) {
      continue;
    }

    let request: JsonRpcRequest;
    try {
      request = parseJsonRpcLine(trimmed);
    } catch (err) {
      const code = err instanceof McpProtocolError ? err.code : JSON_RPC_ERRORS.PARSE_ERROR;
      const message = err instanceof Error ? err.message : "Parse error";
      io.stdout(`${JSON.stringify(makeJsonRpcError(null, code, message))}\n`);
      continue;
    }

    const response = await handleMcpRequest(ctx, request);
    if (response !== null) {
      io.stdout(`${JSON.stringify(response)}\n`);
    }
  }
}
