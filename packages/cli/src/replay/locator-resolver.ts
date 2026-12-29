import { cssEscape, escapeAttrValue } from "../codegen.js";
import type { TargetSource } from "@report-any/core";

export interface ResolvedLocator {
  resolved: boolean;
  selector: string | null;
  strategy: "data-ra-key" | "name" | "id" | "unresolved";
  todo_reason?: string;
}

export function resolveBreadcrumbLocator(
  targetKey: string,
  targetSource?: TargetSource,
): ResolvedLocator {
  if (targetSource === "data-ra-key") {
    return {
      resolved: true,
      selector: `[data-ra-key="${escapeAttrValue(targetKey)}"]`,
      strategy: "data-ra-key",
    };
  }

  if (targetSource === "name") {
    return {
      resolved: true,
      selector: `[name="${escapeAttrValue(targetKey)}"]`,
      strategy: "name",
    };
  }

  if (targetSource === "id") {
    return {
      resolved: true,
      selector: `#${cssEscape(targetKey)}`,
      strategy: "id",
    };
  }

  return {
    resolved: false,
    selector: null,
    strategy: "unresolved",
    todo_reason:
      targetSource === "anonymous"
        ? `target_source "anonymous" para "${targetKey}"; añade data-ra-key estatico para replay deterministico`
        : `target_source "${targetSource ?? "ausente"}" no resoluble a locator DOM para "${targetKey}"`,
  };
}

export function resolveParameterizedRoute(
  route: string,
  routeParams: Readonly<Record<string, string>> = {},
): string {
  const segments = route.split("/");
  const resolved = segments.map((seg) => {
    if (!seg.startsWith(":") || seg.length < 2) {
      return seg;
    }
    const paramName = seg.slice(1);
    const override = routeParams[paramName];
    if (override !== undefined) {
      return encodeURIComponent(override);
    }
    switch (paramName) {
      case "uuid":
        return "00000000-0000-4000-8000-000000000001";
      case "id":
      case "orderId":
        return "1";
      case "hash":
        return "0123456789abcdef";
      case "token":
        return "sample-token";
      case "email":
        return encodeURIComponent("qa+user@example.invalid");
      default:
        return `sample-${paramName}`;
    }
  });
  const path = resolved.join("/");
  return path.startsWith("/") ? path : `/${path}`;
}

export function joinBaseUrl(baseUrl: string | undefined, resolvedPath: string): string {
  if (!baseUrl || baseUrl.trim().length === 0) {
    return resolvedPath;
  }
  const normalizedBase = baseUrl.replace(/\/+$/, "");
  const normalizedPath = resolvedPath.startsWith("/") ? resolvedPath : `/${resolvedPath}`;
  return `${normalizedBase}${normalizedPath}`;
}
