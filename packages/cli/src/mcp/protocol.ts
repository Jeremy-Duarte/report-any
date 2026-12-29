export const JSON_RPC_VERSION = "2.0" as const;
export const MCP_PROTOCOL_VERSION = "2024-11-05";

export const JSON_RPC_ERRORS = {
  PARSE_ERROR: -32700,
  INVALID_REQUEST: -32600,
  METHOD_NOT_FOUND: -32601,
  INVALID_PARAMS: -32602,
  INTERNAL_ERROR: -32603,
} as const;

export type JsonRpcId = string | number | null;

export interface JsonRpcRequest {
  jsonrpc: "2.0";
  id?: JsonRpcId;
  method: string;
  params?: Record<string, unknown>;
}

export interface JsonRpcErrorObject {
  code: number;
  message: string;
  data?: unknown;
}

export interface JsonRpcResponse {
  jsonrpc: "2.0";
  id: JsonRpcId;
  result?: unknown;
  error?: JsonRpcErrorObject;
}

export class McpProtocolError extends Error {
  public readonly code: number;

  constructor(code: number, message: string) {
    super(message);
    this.name = "McpProtocolError";
    this.code = code;
  }
}

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function parseJsonRpcLine(line: string): JsonRpcRequest {
  let parsed: unknown;
  try {
    parsed = JSON.parse(line);
  } catch {
    throw new McpProtocolError(JSON_RPC_ERRORS.PARSE_ERROR, "Invalid JSON");
  }

  if (!isPlainObject(parsed)) {
    throw new McpProtocolError(JSON_RPC_ERRORS.INVALID_REQUEST, "Request must be a JSON object");
  }

  if (parsed.jsonrpc !== "2.0" || typeof parsed.method !== "string" || parsed.method.length === 0) {
    throw new McpProtocolError(
      JSON_RPC_ERRORS.INVALID_REQUEST,
      'Request must include jsonrpc: "2.0" and non-empty string method',
    );
  }

  if (
    "id" in parsed &&
    parsed.id !== null &&
    typeof parsed.id !== "string" &&
    typeof parsed.id !== "number"
  ) {
    throw new McpProtocolError(JSON_RPC_ERRORS.INVALID_REQUEST, "Invalid request id");
  }

  const rawParams = parsed.params;
  if (rawParams !== undefined && !isPlainObject(rawParams)) {
    throw new McpProtocolError(JSON_RPC_ERRORS.INVALID_PARAMS, "params must be an object");
  }

  return {
    jsonrpc: "2.0",
    ...(parsed.id !== undefined ? { id: parsed.id as JsonRpcId } : {}),
    method: parsed.method,
    ...(rawParams !== undefined ? { params: rawParams } : {}),
  };
}

export function makeJsonRpcSuccess(id: JsonRpcId, result: unknown): JsonRpcResponse {
  return {
    jsonrpc: JSON_RPC_VERSION,
    id,
    result,
  };
}

export function makeJsonRpcError(
  id: JsonRpcId,
  code: number,
  message: string,
): JsonRpcResponse {
  return {
    jsonrpc: JSON_RPC_VERSION,
    id,
    error: { code, message },
  };
}
