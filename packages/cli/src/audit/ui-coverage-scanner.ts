import { lstat, readdir, readFile, realpath } from "node:fs/promises";
import { extname, join, resolve } from "node:path";
import { SEMANTIC_KEY_RE } from "@report-any/core";
import { isSubpathInside } from "../args.js";
import type { AuditFinding } from "./privacy-auditor.js";

const UI_EXTENSIONS = new Set([".html", ".svelte", ".jsx", ".tsx", ".vue"]);
const IGNORED_DIRS = new Set([
  "node_modules",
  ".git",
  "dist",
  "build",
  ".svelte-kit",
  ".next",
  ".nuxt",
  "coverage",
]);

const INTERACTIVE_TAGS = new Set(["button", "a", "input", "textarea", "select", "form"]);
const VOID_TAGS = new Set([
  "area",
  "base",
  "br",
  "col",
  "embed",
  "hr",
  "img",
  "input",
  "link",
  "meta",
  "param",
  "source",
  "track",
  "wbr",
]);

export interface UiAllowlistConfig {
  allowed_keys: string[];
  allowed_key_prefixes: string[];
}

export interface UiCoverageScanResult {
  files_scanned: number;
  interactive_elements: number;
  covered_elements: number;
  ignored_elements: number;
  coverage_pct: number;
  findings: AuditFinding[];
}

interface ParsedAttr {
  name: string;
  rawValue: string | null;
  kind: "bare" | "quoted" | "expr";
  line: number;
  column: number;
}

function buildLineStarts(source: string): number[] {
  const starts = [0];
  for (let i = 0; i < source.length; i += 1) {
    if (source.charCodeAt(i) === 10) {
      starts.push(i + 1);
    }
  }
  return starts;
}

function offsetToLineCol(starts: readonly number[], offset: number): { line: number; column: number } {
  let lo = 0;
  let hi = starts.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const val = starts[mid] ?? 0;
    if (val <= offset) {
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  const lineIndex = Math.max(0, hi);
  const lineStart = starts[lineIndex] ?? 0;
  return { line: lineIndex + 1, column: offset - lineStart + 1 };
}

function isIdentStart(ch: string): boolean {
  return /[A-Za-z]/.test(ch);
}

function isTagNameChar(ch: string): boolean {
  return /[A-Za-z0-9._:-]/.test(ch);
}

function isAttrNameChar(ch: string): boolean {
  return /[A-Za-z0-9_.:@[\]-]/.test(ch);
}

function skipRawBlock(source: string, from: number, tagName: string): number {
  const re = new RegExp(`</${tagName}\\s*>`, "gi");
  re.lastIndex = from;
  const match = re.exec(source);
  return match ? match.index + match[0].length : source.length;
}

function readJsBalancedBrace(source: string, openBraceIndex: number): number {
  let depth = 0;
  let i = openBraceIndex;
  while (i < source.length) {
    const ch = source[i] ?? "";
    const next = source[i + 1] ?? "";
    if (ch === "/" && next === "/") {
      const nl = source.indexOf("\n", i + 2);
      i = nl === -1 ? source.length : nl + 1;
      continue;
    }
    if (ch === "/" && next === "*") {
      const end = source.indexOf("*/", i + 2);
      i = end === -1 ? source.length : end + 2;
      continue;
    }
    if (ch === "'" || ch === '"') {
      const quote = ch;
      i += 1;
      while (i < source.length) {
        if (source[i] === "\\") {
          i += 2;
          continue;
        }
        if (source[i] === quote) {
          i += 1;
          break;
        }
        i += 1;
      }
      continue;
    }
    if (ch === "`") {
      i += 1;
      while (i < source.length) {
        if (source[i] === "\\") {
          i += 2;
          continue;
        }
        if (source[i] === "$" && source[i + 1] === "{") {
          i = readJsBalancedBrace(source, i + 1);
          continue;
        }
        if (source[i] === "`") {
          i += 1;
          break;
        }
        i += 1;
      }
      continue;
    }
    if (ch === "{") {
      depth += 1;
    } else if (ch === "}") {
      depth -= 1;
      if (depth === 0) {
        return i + 1;
      }
    }
    i += 1;
  }
  return source.length;
}

function extractPureStaticLiteral(raw: string): string | null {
  const trimmed = raw.trim();
  if (trimmed.length >= 2) {
    const first = trimmed[0];
    const last = trimmed[trimmed.length - 1];
    if ((first === '"' && last === '"') || (first === "'" && last === "'")) {
      const inner = trimmed.slice(1, -1);
      if (inner.includes(first) && !inner.includes(`\\${first}`)) {
        return null;
      }
      return inner;
    }
    if (first === "`" && last === "`") {
      const inner = trimmed.slice(1, -1);
      if (!inner.includes("${") && !inner.includes("`")) {
        return inner;
      }
    }
  }
  return null;
}

function isDynamicRaKeyValue(attr: ParsedAttr, ext: string): { dynamic: boolean; staticValue: string | null } {
  const lowerName = attr.name.toLowerCase();
  const isBoundName =
    lowerName === ":data-ra-key" ||
    lowerName === "v-bind:data-ra-key" ||
    lowerName === "[attr.data-ra-key]";

  if (attr.rawValue === null) {
    return { dynamic: false, staticValue: "" };
  }

  if (attr.kind === "expr") {
    const pure = extractPureStaticLiteral(attr.rawValue);
    if (pure !== null) {
      return { dynamic: false, staticValue: pure };
    }
    return { dynamic: true, staticValue: null };
  }

  if (isBoundName) {
    const pure = extractPureStaticLiteral(attr.rawValue);
    if (pure !== null) {
      return { dynamic: false, staticValue: pure };
    }
    return { dynamic: true, staticValue: null };
  }

  const val = attr.rawValue;
  if (val.includes("{{") || val.includes("${")) {
    return { dynamic: true, staticValue: null };
  }
  if ((ext === ".svelte" || ext === ".jsx" || ext === ".tsx") && /\{[^}]+\}/.test(val)) {
    return { dynamic: true, staticValue: null };
  }

  return { dynamic: false, staticValue: val };
}

function isAllowlistedKey(key: string, allowlist: UiAllowlistConfig | undefined): boolean {
  if (!allowlist || !SEMANTIC_KEY_RE.test(key)) {
    return false;
  }
  if (allowlist.allowed_keys.includes(key)) {
    return true;
  }
  return allowlist.allowed_key_prefixes.some((prefix) => key.startsWith(prefix));
}

function parseOpeningTag(
  source: string,
  startOffset: number,
  lineStarts: readonly number[],
): {
  tagName: string;
  attrs: ParsedAttr[];
  selfClosing: boolean;
  endOffset: number;
} | null {
  let i = startOffset + 1;
  if (!isIdentStart(source[i] ?? "")) {
    return null;
  }

  const nameStart = i;
  while (i < source.length && isTagNameChar(source[i] ?? "")) {
    i += 1;
  }
  const tagName = source.slice(nameStart, i);
  const attrs: ParsedAttr[] = [];
  let selfClosing = false;

  while (i < source.length) {
    while (i < source.length && /\s/.test(source[i] ?? "")) {
      i += 1;
    }
    if (i >= source.length) {
      return null;
    }
    if (source[i] === "/" && source[i + 1] === ">") {
      selfClosing = true;
      i += 2;
      return { tagName, attrs, selfClosing, endOffset: i };
    }
    if (source[i] === ">") {
      i += 1;
      return { tagName, attrs, selfClosing, endOffset: i };
    }
    // JSX/Svelte spread attributes {...props}
    if (source[i] === "{") {
      i = readJsBalancedBrace(source, i);
      continue;
    }
    if (!isAttrNameChar(source[i] ?? "")) {
      i += 1;
      continue;
    }

    const attrStart = i;
    while (i < source.length && isAttrNameChar(source[i] ?? "")) {
      i += 1;
    }
    const attrName = source.slice(attrStart, i);
    const pos = offsetToLineCol(lineStarts, attrStart);

    while (i < source.length && /\s/.test(source[i] ?? "")) {
      i += 1;
    }

    if (source[i] !== "=") {
      attrs.push({ name: attrName, rawValue: null, kind: "bare", line: pos.line, column: pos.column });
      continue;
    }

    i += 1; // skip '='
    while (i < source.length && /\s/.test(source[i] ?? "")) {
      i += 1;
    }

    const valCh = source[i] ?? "";
    if (valCh === '"' || valCh === "'") {
      const quote = valCh;
      i += 1;
      const valStart = i;
      while (i < source.length) {
        if (source[i] === "\\") {
          i += 2;
          continue;
        }
        if (source[i] === quote) {
          break;
        }
        i += 1;
      }
      const rawValue = source.slice(valStart, i);
      if (i < source.length && source[i] === quote) {
        i += 1;
      }
      attrs.push({
        name: attrName,
        rawValue,
        kind: "quoted",
        line: pos.line,
        column: pos.column,
      });
    } else if (valCh === "{") {
      const exprStart = i + 1;
      const exprEnd = readJsBalancedBrace(source, i);
      const rawValue = source.slice(exprStart, Math.max(exprStart, exprEnd - 1));
      i = exprEnd;
      attrs.push({
        name: attrName,
        rawValue,
        kind: "expr",
        line: pos.line,
        column: pos.column,
      });
    } else {
      const valStart = i;
      while (i < source.length && !/[\s>]/.test(source[i] ?? "")) {
        if (source[i] === "/" && source[i + 1] === ">") {
          break;
        }
        i += 1;
      }
      attrs.push({
        name: attrName,
        rawValue: source.slice(valStart, i),
        kind: "quoted",
        line: pos.line,
        column: pos.column,
      });
    }
  }

  return null;
}

export function scanUiTemplateContent(
  source: string,
  filePath: string,
  allowlist?: UiAllowlistConfig,
): {
  interactive_elements: number;
  covered_elements: number;
  ignored_elements: number;
  findings: AuditFinding[];
} {
  const ext = extname(filePath).toLowerCase();
  const isMarkupWithScript = ext === ".html" || ext === ".svelte" || ext === ".vue";
  const lineStarts = buildLineStarts(source);
  const findings: AuditFinding[] = [];

  let interactiveCount = 0;
  let coveredCount = 0;
  let ignoredCount = 0;

  const openStack: Array<{ tag: string; ignored: boolean }> = [];
  let i = 0;

  while (i < source.length) {
    if (!isMarkupWithScript && (ext === ".jsx" || ext === ".tsx")) {
      if (source[i] === "/" && source[i + 1] === "/") {
        const nl = source.indexOf("\n", i + 2);
        i = nl === -1 ? source.length : nl + 1;
        continue;
      }
      if (source[i] === "/" && source[i + 1] === "*") {
        const end = source.indexOf("*/", i + 2);
        i = end === -1 ? source.length : end + 2;
        continue;
      }
    }

    if (source.startsWith("<!--", i)) {
      const end = source.indexOf("-->", i + 4);
      i = end === -1 ? source.length : end + 3;
      continue;
    }

    if (source[i] !== "<") {
      i += 1;
      continue;
    }

    if (source[i + 1] === "!" || source[i + 1] === "?") {
      const end = source.indexOf(">", i + 2);
      i = end === -1 ? source.length : end + 1;
      continue;
    }

    // Closing tag
    if (source[i + 1] === "/") {
      const closeStart = i + 2;
      let j = closeStart;
      while (j < source.length && isTagNameChar(source[j] ?? "")) {
        j += 1;
      }
      const closeName = source.slice(closeStart, j).toLowerCase();
      const gt = source.indexOf(">", j);
      i = gt === -1 ? source.length : gt + 1;
      for (let s = openStack.length - 1; s >= 0; s -= 1) {
        if (openStack[s]?.tag === closeName) {
          openStack.length = s;
          break;
        }
      }
      continue;
    }

    const parsed = parseOpeningTag(source, i, lineStarts);
    if (!parsed) {
      i += 1;
      continue;
    }

    const lowerTag = parsed.tagName.toLowerCase();
    const tagPos = offsetToLineCol(lineStarts, i);
    i = parsed.endOffset;

    if (isMarkupWithScript && (lowerTag === "script" || lowerTag === "style") && !parsed.selfClosing) {
      i = skipRawBlock(source, i, lowerTag);
      continue;
    }

    const hasSelfIgnore = parsed.attrs.some((a) => a.name.toLowerCase() === "data-ra-ignore");
    const ancestorIgnored = openStack.some((entry) => entry.ignored);
    const effectiveIgnored = hasSelfIgnore || ancestorIgnored;

    if (!parsed.selfClosing && !VOID_TAGS.has(lowerTag)) {
      openStack.push({ tag: lowerTag, ignored: effectiveIgnored });
    }

    // Always inspect data-ra-key bindings even on non-interactive tags (privacy first!).
    const raKeyAttrs = parsed.attrs.filter((a) => {
      const lower = a.name.toLowerCase();
      return (
        lower === "data-ra-key" ||
        lower === ":data-ra-key" ||
        lower === "v-bind:data-ra-key" ||
        lower === "[attr.data-ra-key]"
      );
    });

    let hasValidStaticRaKey = false;
    let hasInvalidOrDynamicRaKey = false;

    for (const keyAttr of raKeyAttrs) {
      const evaluation = isDynamicRaKeyValue(keyAttr, ext);
      if (evaluation.dynamic) {
        hasInvalidOrDynamicRaKey = true;
        findings.push({
          rule_id: "unsafe-dynamic-ra-key",
          category: "privacy",
          severity: "error",
          message: `Atributo "${keyAttr.name}" dinamico o interpolado en <${parsed.tagName}>; prohibido por riesgo de fuga PII.`,
          file: filePath,
          line: keyAttr.line,
          column: keyAttr.column,
        });
      } else if (
        evaluation.staticValue === null ||
        !SEMANTIC_KEY_RE.test(evaluation.staticValue)
      ) {
        hasInvalidOrDynamicRaKey = true;
        findings.push({
          rule_id: "invalid-ra-key",
          category: "privacy",
          severity: "error",
          message: `Clave data-ra-key invalida "${evaluation.staticValue ?? ""}" en <${parsed.tagName}>; debe cumplir SemanticKey.`,
          file: filePath,
          line: keyAttr.line,
          column: keyAttr.column,
        });
      } else {
        hasValidStaticRaKey = true;
      }
    }

    // Check if element is critical interactive.
    const typeAttr = parsed.attrs.find((a) => a.name.toLowerCase() === "type");
    const isHiddenInput =
      lowerTag === "input" &&
      typeAttr?.kind === "quoted" &&
      typeAttr.rawValue?.toLowerCase() === "hidden";
    const hasButtonRole = parsed.attrs.some(
      (a) =>
        a.name.toLowerCase() === "role" &&
        a.kind === "quoted" &&
        a.rawValue?.toLowerCase() === "button",
    );
    const hasClickHandler = parsed.attrs.some((a) => {
      const lower = a.name.toLowerCase();
      return (
        lower === "onclick" ||
        lower === "on:click" ||
        lower === "@click" ||
        lower === "v-on:click" ||
        lower === "(click)"
      );
    });

    const isInteractive =
      !isHiddenInput &&
      (INTERACTIVE_TAGS.has(lowerTag) || hasButtonRole || hasClickHandler);

    if (!isInteractive) {
      continue;
    }

    if (effectiveIgnored) {
      ignoredCount += 1;
      continue;
    }

    interactiveCount += 1;

    if (hasValidStaticRaKey) {
      coveredCount += 1;
      continue;
    }

    const nameAttr = parsed.attrs.find(
      (a) => a.name.toLowerCase() === "name" && a.kind === "quoted" && a.rawValue !== null,
    );
    const idAttr = parsed.attrs.find(
      (a) => a.name.toLowerCase() === "id" && a.kind === "quoted" && a.rawValue !== null,
    );

    if (
      (nameAttr?.rawValue && isAllowlistedKey(nameAttr.rawValue, allowlist)) ||
      (idAttr?.rawValue && isAllowlistedKey(idAttr.rawValue, allowlist))
    ) {
      coveredCount += 1;
      continue;
    }

    if (!hasInvalidOrDynamicRaKey) {
      findings.push({
        rule_id: "missing-ra-key",
        category: "coverage",
        severity: "warning",
        message: `Elemento interactivo <${parsed.tagName}> sin data-ra-key ni data-ra-ignore (ni allowlist).`,
        file: filePath,
        line: tagPos.line,
        column: tagPos.column,
      });
    }
  }

  return {
    interactive_elements: interactiveCount,
    covered_elements: coveredCount,
    ignored_elements: ignoredCount,
    findings,
  };
}

async function collectUiFiles(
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
    if (UI_EXTENSIONS.has(extname(realTarget).toLowerCase())) {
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
    if (IGNORED_DIRS.has(entry.name)) {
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
      await collectUiFiles(childReal, confinedRootReal, out);
    } else if (childInfo.isFile() && UI_EXTENSIONS.has(extname(childReal).toLowerCase())) {
      out.push(childReal);
    }
  }
}

export async function scanUiCoveragePath(
  targetPath: string,
  options: { allowlist?: UiAllowlistConfig; confinedRootReal?: string } = {},
): Promise<UiCoverageScanResult> {
  const files: string[] = [];
  await collectUiFiles(targetPath, options.confinedRootReal, files);

  let interactive = 0;
  let covered = 0;
  let ignored = 0;
  const findings: AuditFinding[] = [];

  for (const file of files) {
    const content = await readFile(file, "utf8");
    const result = scanUiTemplateContent(content, file, options.allowlist);
    interactive += result.interactive_elements;
    covered += result.covered_elements;
    ignored += result.ignored_elements;
    findings.push(...result.findings);
  }

  const coveragePct =
    interactive === 0 ? 100 : Math.round((covered / interactive) * 10000) / 100;

  return {
    files_scanned: files.length,
    interactive_elements: interactive,
    covered_elements: covered,
    ignored_elements: ignored,
    coverage_pct: coveragePct,
    findings,
  };
}
