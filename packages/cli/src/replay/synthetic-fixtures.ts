import type { Breadcrumb, ReportV1 } from "@report-any/core";
import { deterministicHash6 } from "../codegen.js";
import {
  joinBaseUrl,
  resolveBreadcrumbLocator,
  resolveParameterizedRoute,
  type ResolvedLocator,
} from "./locator-resolver.js";

export type ReplayStepKind = "navigate" | "click" | "fill" | "submit" | "error_marker" | "note";

export interface ReplayStep {
  seq: number;
  kind: ReplayStepKind;
  action: string;
  target_key: string;
  target_source: string | null;
  locator: ResolvedLocator;
  url?: string;
  route?: string;
  parameterized_route?: string;
  synthetic_value?: string;
  description: string;
}

export interface ReplayPlan {
  report_id: string;
  category: string;
  error_fingerprint: string | null;
  ticket_ref_id: string | null;
  base_url: string | null;
  initial_url: string | null;
  steps: ReplayStep[];
  unresolved_count: number;
  warnings: string[];
}

export interface BuildReplayPlanOptions {
  base_url?: string;
  fixtures?: Readonly<Record<string, string>>;
  route_params?: Readonly<Record<string, string>>;
}

export function getSyntheticFixtureValue(
  targetKey: string,
  overrides: Readonly<Record<string, string>> = {},
): string {
  if (Object.prototype.hasOwnProperty.call(overrides, targetKey)) {
    return overrides[targetKey] ?? "";
  }

  const lower = targetKey.toLowerCase();
  const suffix = lower.split(/[._:-]/).pop() ?? lower;

  if (suffix.includes("email") || suffix.includes("mail")) {
    return "qa+user@example.invalid";
  }
  if (suffix.includes("phone") || suffix.includes("mobile") || suffix.includes("tel")) {
    return "0000000000";
  }
  if (suffix.includes("search") || suffix.includes("query")) {
    return "sample-query";
  }
  if (suffix.includes("password") || suffix.includes("passwd") || suffix.includes("pwd")) {
    return "SyntheticTest!00";
  }
  if (suffix.includes("code") || suffix.includes("otp") || suffix.includes("pin")) {
    return "000000";
  }
  if (suffix.includes("url") || suffix.includes("site")) {
    return "https://example.invalid";
  }
  if (suffix.includes("date")) {
    return "2026-01-15";
  }
  if (suffix.includes("name") || suffix.includes("holder") || suffix.includes("user")) {
    return "QA Synthetic User";
  }
  if (suffix.includes("amount") || suffix.includes("price") || suffix.includes("qty") || suffix.includes("count")) {
    return "1";
  }
  return `fixture-${deterministicHash6(targetKey)}`;
}

function classifyStep(
  crumb: Breadcrumb,
  options: BuildReplayPlanOptions,
): ReplayStep {
  const locator = resolveBreadcrumbLocator(crumb.target_key, crumb.target_source);

  if (crumb.type === "navigation" || crumb.action === "route.change") {
    const rawRoute = crumb.route ?? "/";
    const resolvedRoute = resolveParameterizedRoute(rawRoute, options.route_params);
    const fullUrl = joinBaseUrl(options.base_url, resolvedRoute);
    return {
      seq: crumb.seq,
      kind: "navigate",
      action: crumb.action,
      target_key: crumb.target_key,
      target_source: crumb.target_source ?? null,
      locator: { resolved: true, selector: null, strategy: "data-ra-key" },
      route: resolvedRoute,
      parameterized_route: rawRoute,
      url: fullUrl,
      description: `Navegar a ${fullUrl}`,
    };
  }

  if (crumb.type === "ui") {
    if (crumb.action === "input.interacted" || crumb.action === "input" || crumb.action === "change") {
      const value = getSyntheticFixtureValue(crumb.target_key, options.fixtures);
      return {
        seq: crumb.seq,
        kind: "fill",
        action: crumb.action,
        target_key: crumb.target_key,
        target_source: crumb.target_source ?? null,
        locator,
        synthetic_value: value,
        description: locator.resolved
          ? `Rellenar ${locator.selector} con fixture sintetico deterministico`
          : `TODO rellenar "${crumb.target_key}" (${locator.todo_reason ?? "sin locator"})`,
      };
    }

    if (crumb.action === "submit") {
      return {
        seq: crumb.seq,
        kind: "submit",
        action: crumb.action,
        target_key: crumb.target_key,
        target_source: crumb.target_source ?? null,
        locator,
        description: locator.resolved
          ? `Enviar formulario ${locator.selector}`
          : `TODO enviar formulario "${crumb.target_key}" (${locator.todo_reason ?? "sin locator"})`,
      };
    }

    return {
      seq: crumb.seq,
      kind: "click",
      action: crumb.action,
      target_key: crumb.target_key,
      target_source: crumb.target_source ?? null,
      locator,
      description: locator.resolved
        ? `Hacer click en ${locator.selector}`
        : `TODO hacer click en "${crumb.target_key}" (${locator.todo_reason ?? "sin locator"})`,
    };
  }

  if (crumb.type === "error" || crumb.action === "error.captured") {
    return {
      seq: crumb.seq,
      kind: "error_marker",
      action: crumb.action,
      target_key: crumb.target_key,
      target_source: crumb.target_source ?? null,
      locator: { resolved: true, selector: null, strategy: "data-ra-key" },
      description: `Punto de captura de error en "${crumb.target_key}"`,
    };
  }

  return {
    seq: crumb.seq,
    kind: "note",
    action: crumb.action,
    target_key: crumb.target_key,
    target_source: crumb.target_source ?? null,
    locator: { resolved: true, selector: null, strategy: "data-ra-key" },
    description: `[${crumb.type}] ${crumb.action} -> ${crumb.target_key}${crumb.http_method ? ` (${crumb.http_method}${crumb.http_status !== undefined ? ` ${crumb.http_status}` : ""})` : ""}`,
  };
}

export function buildReplayPlan(
  report: ReportV1,
  options: BuildReplayPlanOptions = {},
): ReplayPlan {
  const steps: ReplayStep[] = [];
  const warnings: string[] = [];

  const envRoute = report.environment.route;
  let initialUrl: string | null = null;

  const classifiedSteps = report.breadcrumbs.map((crumb) => classifyStep(crumb, options));
  const firstStep = classifiedSteps[0];
  const startsWithNavigation = firstStep !== undefined && firstStep.kind === "navigate";
  const firstNavIndex = classifiedSteps.findIndex((s) => s.kind === "navigate");
  const hasAnyNavigation = firstNavIndex !== -1;
  const firstInteractiveIndex = classifiedSteps.findIndex(
    (s) => s.kind === "click" || s.kind === "fill" || s.kind === "submit",
  );
  const hasInteractiveSteps = firstInteractiveIndex !== -1;
  const hasInteractiveBeforeFirstNav =
    hasInteractiveSteps && (!hasAnyNavigation || firstInteractiveIndex < firstNavIndex);
  const hasBaseUrl = typeof options.base_url === "string" && options.base_url.trim().length > 0;

  if (!startsWithNavigation && envRoute) {
    const resolvedRoute = resolveParameterizedRoute(envRoute, options.route_params);
    initialUrl = joinBaseUrl(options.base_url, resolvedRoute);
    steps.push({
      seq: 0,
      kind: "navigate",
      action: "route.initial",
      target_key: "route.initial",
      target_source: "route",
      locator: { resolved: true, selector: null, strategy: "data-ra-key" },
      route: resolvedRoute,
      parameterized_route: envRoute,
      url: initialUrl,
      description: `Navegar a ruta inicial ${initialUrl}`,
    });
  } else if (startsWithNavigation) {
    initialUrl = firstStep.url ?? (hasBaseUrl ? joinBaseUrl(options.base_url, "/") : "/");
  } else if ((!hasAnyNavigation && (hasInteractiveSteps || hasBaseUrl)) || hasInteractiveBeforeFirstNav) {
    initialUrl = joinBaseUrl(options.base_url, "/");
    steps.push({
      seq: 0,
      kind: "navigate",
      action: "route.initial",
      target_key: "route.initial",
      target_source: "route",
      locator: { resolved: true, selector: null, strategy: "data-ra-key" },
      route: "/",
      parameterized_route: "/",
      url: initialUrl,
      description: `Navegar a URL inicial ${initialUrl}`,
    });
  } else if (hasAnyNavigation) {
    initialUrl = classifiedSteps[firstNavIndex]?.url ?? null;
  } else if (hasBaseUrl) {
    initialUrl = joinBaseUrl(options.base_url, "/");
  }

  for (const step of classifiedSteps) {
    const prevStep = steps[steps.length - 1];
    if (
      step.kind === "navigate" &&
      prevStep !== undefined &&
      prevStep.kind === "navigate" &&
      prevStep.url === step.url
    ) {
      continue;
    }
    steps.push(step);
    if ((step.kind === "click" || step.kind === "fill" || step.kind === "submit") && !step.locator.resolved) {
      warnings.push(`Paso #${step.seq} (${step.target_key}): ${step.locator.todo_reason ?? "sin locator"}`);
    }
  }

  const unresolvedCount = steps.filter(
    (s) => (s.kind === "click" || s.kind === "fill" || s.kind === "submit") && !s.locator.resolved,
  ).length;

  return {
    report_id: report.report_id,
    category: report.category,
    error_fingerprint: report.error_fingerprint ?? null,
    ticket_ref_id: report.ticket_ref?.id ?? null,
    base_url: options.base_url ?? null,
    initial_url: initialUrl,
    steps,
    unresolved_count: unresolvedCount,
    warnings,
  };
}

export function buildReproSteps(plan: ReplayPlan): string[] {
  const lines: string[] = [];
  let index = 1;
  for (const step of plan.steps) {
    lines.push(`${index}. ${step.description}`);
    index += 1;
  }
  return lines;
}
