import { lstat, readdir, realpath } from "node:fs/promises";
import { basename, extname, join, relative, resolve, sep } from "node:path";
import {
  DefaultScrubberPlugin,
  isForbiddenKey,
  normalizeReportKeys,
  validateReport,
  type ReportV1,
  type ValidationIssue,
} from "@report-any/core";
import { isSubpathInside, readJsonFile } from "../args.js";

export type AuditSeverity = "error" | "warning" | "note";
export type AuditCategory = "privacy" | "schema" | "coverage";

export interface AuditFinding {
  rule_id: string;
  category: AuditCategory;
  severity: AuditSeverity;
  message: string;
  file: string;
  path?: string;
  line?: number;
  column?: number;
}

export interface AuditedReportSummary {
  file: string;
  valid_schema: boolean;
  privacy_clean: boolean;
  redaction_rules_triggered: string[];
  additional_redactions: number;
  anonymous_breadcrumbs: number;
  normalized_report: ReportV1 | null;
}

export interface AuditReportsResult {
  files_scanned: number;
  findings: AuditFinding[];
  summaries: AuditedReportSummary[];
}

const CANONICAL_SUBJECT_KEYS = new Set([
  "user_token",
  "tenant_token",
  "entity_token",
  "device_token",
  "salt_epoch",
  "userToken",
  "tenantToken",
  "entityToken",
  "deviceToken",
  "saltEpoch",
]);

function collectForbiddenKeys(
  value: unknown,
  currentPath: string,
  seen: WeakSet<object>,
  out: Array<{ path: string; key: string }>,
): void {
  if (value === null || typeof value !== "object") {
    return;
  }
  if (seen.has(value)) {
    return;
  }
  seen.add(value);

  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i += 1) {
      collectForbiddenKeys(value[i], `${currentPath}[${i}]`, seen, out);
    }
    return;
  }

  for (const [key, val] of Object.entries(value as Record<string, unknown>)) {
    const childPath = `${currentPath}.${key}`;
    const isCanonicalSubjectField =
      currentPath === "$.subject" && CANONICAL_SUBJECT_KEYS.has(key);
    if (!isCanonicalSubjectField && isForbiddenKey(key)) {
      out.push({ path: childPath, key });
    }
    collectForbiddenKeys(val, childPath, seen, out);
  }
}

function isPrivacySchemaIssue(issue: ValidationIssue): boolean {
  if (
    issue.rule === "ForbiddenKeyPattern" ||
    issue.rule === "user_note" ||
    issue.rule === "user_note_key_only" ||
    issue.rule === "allOf.keyOnlyNoUserNote" ||
    issue.rule === "ParameterizedRoute"
  ) {
    return true;
  }
  if (
    issue.path === "$.user_note" &&
    issue.message.toLowerCase().includes("key-only")
  ) {
    return true;
  }
  return false;
}

function countAnonymousBreadcrumbs(report: unknown): number {
  if (report === null || typeof report !== "object" || Array.isArray(report)) {
    return 0;
  }
  const crumbs = (report as Record<string, unknown>).breadcrumbs;
  if (!Array.isArray(crumbs)) {
    return 0;
  }
  let count = 0;
  for (const crumb of crumbs) {
    if (
      crumb !== null &&
      typeof crumb === "object" &&
      (crumb as Record<string, unknown>).target_source === "anonymous"
    ) {
      count += 1;
    }
  }
  return count;
}

export function auditReportPayload(
  rawPayload: unknown,
  fileLabel: string,
): { findings: AuditFinding[]; summary: AuditedReportSummary } {
  const findings: AuditFinding[] = [];

  // 1. Scan raw payload for forbidden keys (never logs values).
  const forbiddenHits: Array<{ path: string; key: string }> = [];
  collectForbiddenKeys(rawPayload, "$", new WeakSet<object>(), forbiddenHits);
  for (const hit of forbiddenHits) {
    findings.push({
      rule_id: "privacy-leak",
      category: "privacy",
      severity: "error",
      message: `Clave prohibida "${hit.key}" detectada en ${hit.path}.`,
      file: fileLabel,
      path: hit.path,
    });
  }

  // 2. Normalize snake_case <-> camelCase without mutating custom business keys.
  const normalized = normalizeReportKeys(rawPayload, { transform_custom_keys: false });

  // 3. Validate against ReportV1 contract.
  const validation = validateReport(normalized);
  for (const issue of validation.errors) {
    if (issue.rule === "ForbiddenKeyPattern") {
      // Avoid duplicating already-emitted forbidden key errors at the exact same path.
      const alreadyReported = findings.some(
        (f) => f.rule_id === "privacy-leak" && f.path === issue.path,
      );
      if (alreadyReported) {
        continue;
      }
    }
    const privacyIssue = isPrivacySchemaIssue(issue);
    findings.push({
      rule_id: privacyIssue ? "privacy-leak" : "schema-violation",
      category: privacyIssue ? "privacy" : "schema",
      severity: "error",
      message: `${issue.path}: ${issue.message}`,
      file: fileLabel,
      path: issue.path,
    });
  }

  if (lacksReportIdentityFields(normalized)) {
    findings.push({
      rule_id: "non-report-json-hint",
      category: "schema",
      severity: "note",
      message:
        "El archivo JSON carece de schema_version/report_id de ReportV1. Si es un archivo auxiliar, aislalo fuera de --reports o usa --exclude '*.meta.json' (en MCP: exclude_patterns).",
      file: fileLabel,
    });
  }

  // 4. Dry-run DefaultScrubberPlugin to detect residual PII/secrets/query params/amounts/salt.
  const scrubber = new DefaultScrubberPlugin();
  const scrubbed = scrubber.scrub(normalized);
  if (scrubbed.redaction_count > 0) {
    const rules = scrubbed.redacted_rules.length > 0 ? scrubbed.redacted_rules : ["unknown"];
    for (const rule of rules) {
      findings.push({
        rule_id: "privacy-leak",
        category: "privacy",
        severity: "error",
        message: `DefaultScrubberPlugin detecto fuga residual (regla: ${rule}).`,
        file: fileLabel,
      });
    }
  }

  // 5. Warn on anonymous breadcrumbs (not a privacy leak, reduces deterministic replay coverage).
  const anonymousCount = countAnonymousBreadcrumbs(normalized);
  if (anonymousCount > 0) {
    findings.push({
      rule_id: "anonymous-target",
      category: "coverage",
      severity: "warning",
      message: `El reporte contiene ${anonymousCount} breadcrumb(s) con target_source "anonymous".`,
      file: fileLabel,
    });
  }

  const privacyClean = !findings.some((f) => f.category === "privacy");

  return {
    findings,
    summary: {
      file: fileLabel,
      valid_schema: validation.valid,
      privacy_clean: privacyClean,
      redaction_rules_triggered: [...scrubbed.redacted_rules],
      additional_redactions: scrubbed.redaction_count,
      anonymous_breadcrumbs: anonymousCount,
      normalized_report: validation.valid ? (normalized as ReportV1) : null,
    },
  };
}

async function collectJsonFiles(
  targetPath: string,
  confinedRootReal: string | undefined,
  out: string[],
): Promise<void> {
  const absTarget = resolve(targetPath);
  const realTarget = await realpath(absTarget);
  if (confinedRootReal !== undefined && !isSubpathInside(confinedRootReal, realTarget)) {
    throw new Error(`Ruta fuera del directorio confinado: "${targetPath}"`);
  }

  const info = await lstat(realTarget);
  if (info.isFile()) {
    if (extname(realTarget).toLowerCase() === ".json") {
      out.push(realTarget);
    }
    return;
  }

  if (!info.isDirectory()) {
    return;
  }

  const entries = (await readdir(realTarget, { withFileTypes: true })).sort((a, b) =>
    a.name.localeCompare(b.name),
  );
  for (const entry of entries) {
    if (entry.name === "node_modules" || entry.name === ".git") {
      continue;
    }
    const child = join(realTarget, entry.name);
    let childReal: string;
    try {
      childReal = await realpath(child);
    } catch {
      continue;
    }
    if (confinedRootReal !== undefined && !isSubpathInside(confinedRootReal, childReal)) {
      continue;
    }
    const childInfo = await lstat(childReal);
    if (childInfo.isDirectory()) {
      await collectJsonFiles(childReal, confinedRootReal, out);
    } else if (childInfo.isFile() && extname(childReal).toLowerCase() === ".json") {
      out.push(childReal);
    }
  }
}

function lacksReportIdentityFields(normalized: unknown): boolean {
  if (normalized === null || typeof normalized !== "object" || Array.isArray(normalized)) {
    return true;
  }
  const obj = normalized as Record<string, unknown>;
  const hasSchemaVersion =
    typeof obj.schema_version === "string" && obj.schema_version.trim().length > 0;
  const hasReportId = typeof obj.report_id === "string" && obj.report_id.trim().length > 0;
  return !hasSchemaVersion || !hasReportId;
}

interface CompiledExcludePattern {
  readonly regex: RegExp;
  readonly matchBasename: boolean;
}

function normalizeGlobPattern(raw: string): string {
  const posix = raw.trim().replace(/\\/g, "/");
  return posix.replace(/^\.\//, "").replace(/\*{3,}/g, "**");
}

function globToRegExp(pattern: string): RegExp {
  let source = "^";
  let i = 0;
  while (i < pattern.length) {
    const ch = pattern[i] ?? "";
    if (ch === "*") {
      if (pattern[i + 1] === "*") {
        if (pattern[i + 2] === "/") {
          source += "(?:.*/)?";
          i += 3;
          continue;
        }
        source += ".*";
        i += 2;
        continue;
      }
      source += "[^/]*";
      i += 1;
      continue;
    }
    if (ch === "?") {
      source += "[^/]";
      i += 1;
      continue;
    }
    source += ch.replace(/[.+^${}()|[\]\\]/g, "\\$&");
    i += 1;
  }
  source += "$";
  return new RegExp(source);
}

function compileExcludePatterns(patterns: readonly string[] | undefined): CompiledExcludePattern[] {
  if (!patterns || patterns.length === 0) {
    return [];
  }
  const compiled: CompiledExcludePattern[] = [];
  for (const raw of patterns) {
    const normalized = normalizeGlobPattern(raw);
    if (normalized.length === 0) {
      continue;
    }
    compiled.push({
      regex: globToRegExp(normalized),
      matchBasename: !normalized.includes("/"),
    });
  }
  return compiled;
}

function isExcludedReportFile(
  fileRealPath: string,
  scanRootReal: string,
  compiled: readonly CompiledExcludePattern[],
): boolean {
  if (compiled.length === 0) {
    return false;
  }
  const fileBase = basename(fileRealPath);
  const relPosix = relative(scanRootReal, fileRealPath).split(sep).join("/");
  for (const entry of compiled) {
    if (entry.matchBasename) {
      if (entry.regex.test(fileBase) || entry.regex.test(relPosix)) {
        return true;
      }
    } else if (entry.regex.test(relPosix)) {
      return true;
    }
  }
  return false;
}

export async function auditReportsPath(
  targetPath: string,
  options: { confinedRootReal?: string; excludePatterns?: readonly string[] } = {},
): Promise<AuditReportsResult> {
  const absTarget = resolve(targetPath);
  const scanRootReal = await realpath(absTarget);
  if (options.confinedRootReal !== undefined && !isSubpathInside(options.confinedRootReal, scanRootReal)) {
    throw new Error(`Ruta fuera del directorio confinado: "${targetPath}"`);
  }

  const allFiles: string[] = [];
  await collectJsonFiles(scanRootReal, options.confinedRootReal, allFiles);

  const compiledExcludes = compileExcludePatterns(options.excludePatterns);
  const files =
    compiledExcludes.length === 0
      ? allFiles
      : allFiles.filter((file) => !isExcludedReportFile(file, scanRootReal, compiledExcludes));

  const findings: AuditFinding[] = [];
  const summaries: AuditedReportSummary[] = [];

  for (const file of files) {
    const payload = await readJsonFile(file);
    const result = auditReportPayload(payload, file);
    findings.push(...result.findings);
    summaries.push(result.summary);
  }

  return {
    files_scanned: files.length,
    findings,
    summaries,
  };
}
