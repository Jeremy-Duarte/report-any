import { lstat, readdir, readFile, realpath } from "node:fs/promises";
import { extname, join, resolve } from "node:path";
import { SEMANTIC_KEY_RE } from "@report-any/core";
import { isSubpathInside } from "../args.js";
import type { AuditFinding } from "./privacy-auditor.js";

const MARKUP_UI_EXTENSIONS = new Set([".html", ".svelte", ".jsx", ".tsx", ".vue"]);
const SCRIPT_UI_EXTENSIONS = new Set([".ts", ".js", ".mjs"]);
const TEST_SCRIPT_RE = /\.(?:test|spec)\.(?:ts|js|mjs)$/i;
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
const INTERACTIVE_EVENT_NAMES = new Set(["click", "submit", "input", "change"]);
const NAV_WRAPPER_TAGS = new Set([
  "navlink",
  "routerlink",
  "nuxtlink",
  "applink",
  "nav-link",
  "router-link",
  "nuxt-link",
  "app-link",
]);
const NAV_LINK_ATTRS = new Set([
  "to",
  ":to",
  "v-bind:to",
  "href",
  ":href",
  "v-bind:href",
  "routerlink",
  "[routerlink]",
]);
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
  return /[A-Za-z0-9_.:@[\]()|-]/.test(ch);
}

function isInteractiveEventAttr(attrName: string): boolean {
  const lower = attrName.toLowerCase();
  if (
    lower === "onclick" ||
    lower === "onsubmit" ||
    lower === "oninput" ||
    lower === "onchange"
  ) {
    return true;
  }
  if (lower.startsWith("@")) {
    const eventName = lower.slice(1).split(".")[0] ?? "";
    return INTERACTIVE_EVENT_NAMES.has(eventName);
  }
  if (lower.startsWith("v-on:")) {
    const eventName = lower.slice(5).split(".")[0] ?? "";
    return INTERACTIVE_EVENT_NAMES.has(eventName);
  }
  if (lower.startsWith("on:")) {
    const eventName = lower.slice(3).split("|")[0] ?? "";
    return INTERACTIVE_EVENT_NAMES.has(eventName);
  }
  if (lower.startsWith("(") && lower.endsWith(")")) {
    const eventName = lower.slice(1, -1).split(".")[0] ?? "";
    return INTERACTIVE_EVENT_NAMES.has(eventName);
  }
  return false;
}

function skipJsString(source: string, quoteIndex: number): number {
  const quote = source[quoteIndex] ?? "";
  let i = quoteIndex + 1;
  while (i < source.length) {
    if (source[i] === "\\") {
      i += 2;
      continue;
    }
    if (quote === "`" && source[i] === "$" && source[i + 1] === "{") {
      i = readJsBalancedBrace(source, i + 1);
      continue;
    }
    if (source[i] === quote) {
      return i + 1;
    }
    i += 1;
  }
  return source.length;
}

function skipJsWhitespaceAndComments(source: string, startIndex: number): number {
  let i = startIndex;
  while (i < source.length) {
    const ch = source[i] ?? "";
    const next = source[i + 1] ?? "";
    if (/\s/.test(ch)) {
      i += 1;
      continue;
    }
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
    break;
  }
  return i;
}

function readBalancedArgExpr(source: string, startIndex: number): string {
  let i = startIndex;
  let parenDepth = 0;
  let braceDepth = 0;
  let bracketDepth = 0;
  while (i < source.length) {
    const ch = source[i] ?? "";
    if (ch === '"' || ch === "'" || ch === "`") {
      i = skipJsString(source, i);
      continue;
    }
    if (ch === "/" && source[i + 1] === "/") {
      const nl = source.indexOf("\n", i + 2);
      i = nl === -1 ? source.length : nl + 1;
      continue;
    }
    if (ch === "/" && source[i + 1] === "*") {
      const end = source.indexOf("*/", i + 2);
      i = end === -1 ? source.length : end + 2;
      continue;
    }
    if (ch === "(") {
      parenDepth += 1;
    } else if (ch === ")") {
      if (parenDepth === 0 && braceDepth === 0 && bracketDepth === 0) {
        break;
      }
      parenDepth = Math.max(0, parenDepth - 1);
    } else if (ch === "{") {
      braceDepth += 1;
    } else if (ch === "}") {
      braceDepth = Math.max(0, braceDepth - 1);
    } else if (ch === "[") {
      bracketDepth += 1;
    } else if (ch === "]") {
      bracketDepth = Math.max(0, bracketDepth - 1);
    } else if (ch === "," && parenDepth === 0 && braceDepth === 0 && bracketDepth === 0) {
      break;
    }
    i += 1;
  }
  return source.slice(startIndex, i).trim();
}

function escapeRegExp(raw: string): string {
  return raw.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function extractAngularInlineTemplates(
  source: string,
): Array<{ template: string; lineOffset: number; firstLineColOffset: number }> {
  if (!source.includes("@Component")) {
    return [];
  }
  const lineStarts = buildLineStarts(source);
  const results: Array<{ template: string; lineOffset: number; firstLineColOffset: number }> = [];
  let i = 0;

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
    if (ch === '"' || ch === "'" || ch === "`") {
      i = skipJsString(source, i);
      continue;
    }

    if (ch === "@" && source.startsWith("@Component", i)) {
      const afterName = i + "@Component".length;
      const boundary = source[afterName] ?? "";
      if (/[A-Za-z0-9_$]/.test(boundary)) {
        i = afterName;
        continue;
      }
      const openParen = skipJsWhitespaceAndComments(source, afterName);
      if (source[openParen] !== "(") {
        i = afterName;
        continue;
      }
      const openBrace = skipJsWhitespaceAndComments(source, openParen + 1);
      if (source[openBrace] !== "{") {
        i = openParen + 1;
        continue;
      }
      const closeBraceEnd = readJsBalancedBrace(source, openBrace);
      const objEnd = Math.max(openBrace + 1, closeBraceEnd - 1);

      let depth = 0;
      let j = openBrace + 1;
      while (j < objEnd) {
        const c = source[j] ?? "";
        const n = source[j + 1] ?? "";
        if (c === "/" && n === "/") {
          const nl = source.indexOf("\n", j + 2);
          j = nl === -1 ? objEnd : nl + 1;
          continue;
        }
        if (c === "/" && n === "*") {
          const end = source.indexOf("*/", j + 2);
          j = end === -1 ? objEnd : end + 2;
          continue;
        }
        if (depth === 0) {
          let propName: string | null = null;
          let afterProp = j;
          if (c === '"' || c === "'") {
            const endStr = skipJsString(source, j);
            propName = source.slice(j + 1, Math.max(j + 1, endStr - 1));
            afterProp = endStr;
          } else if (/[A-Za-z_$]/.test(c)) {
            const prev = source[j - 1] ?? "";
            if (!/[A-Za-z0-9_$]/.test(prev)) {
              let k = j;
              while (k < objEnd && /[A-Za-z0-9_$]/.test(source[k] ?? "")) {
                k += 1;
              }
              propName = source.slice(j, k);
              afterProp = k;
            }
          }
          if (propName === "template") {
            const colonIdx = skipJsWhitespaceAndComments(source, afterProp);
            if (source[colonIdx] === ":") {
              const valIdx = skipJsWhitespaceAndComments(source, colonIdx + 1);
              const quote = source[valIdx] ?? "";
              if (quote === "`" || quote === "'" || quote === '"') {
                const strEnd = skipJsString(source, valIdx);
                const contentStart = valIdx + 1;
                const contentEnd = Math.max(contentStart, strEnd - 1);
                const pos = offsetToLineCol(lineStarts, contentStart);
                results.push({
                  template: source.slice(contentStart, contentEnd),
                  lineOffset: pos.line - 1,
                  firstLineColOffset: pos.column - 1,
                });
                j = strEnd;
                continue;
              }
            }
          }
        }
        if (c === '"' || c === "'" || c === "`") {
          j = skipJsString(source, j);
          continue;
        }
        if (c === "{" || c === "[" || c === "(") {
          depth += 1;
        } else if (c === "}" || c === "]" || c === ")") {
          depth = Math.max(0, depth - 1);
        }
        j += 1;
      }

      i = closeBraceEnd;
      continue;
    }

    i += 1;
  }

  return results;
}

function scanVanillaDynamicControls(
  source: string,
  filePath: string,
  allowlist: UiAllowlistConfig | undefined,
  lineOffset = 0,
  firstLineColOffset = 0,
): {
  interactive_elements: number;
  covered_elements: number;
  ignored_elements: number;
  findings: AuditFinding[];
} {
  if (!source.includes("document.createElement")) {
    return {
      interactive_elements: 0,
      covered_elements: 0,
      ignored_elements: 0,
      findings: [],
    };
  }

  const lineStarts = buildLineStarts(source);
  const findings: AuditFinding[] = [];
  let interactiveCount = 0;
  let coveredCount = 0;
  let ignoredCount = 0;

  const createElRe = /^document\s*\.\s*createElement\s*\(\s*(["'])(button|input|select|textarea|a)\1\s*\)/i;
  const assignRe = /(?:(?:const|let|var)\s+)?([A-Za-z_$][A-Za-z0-9_$]*)\s*=\s*(?:Object\.assign\s*\(\s*)?$/;

  let i = 0;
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
    if (ch === '"' || ch === "'" || ch === "`") {
      i = skipJsString(source, i);
      continue;
    }

    if (ch === "d" && source.startsWith("document", i)) {
      const prev = source[i - 1] ?? "";
      if (!/[A-Za-z0-9_$.]/.test(prev)) {
        const match = createElRe.exec(source.slice(i));
        if (match) {
          const tag = (match[2] ?? "").toLowerCase();
          const callEnd = i + match[0].length;
          const pos = offsetToLineCol(lineStarts, i);
          const mappedLine = lineOffset + pos.line;
          const mappedCol = pos.line === 1 ? firstLineColOffset + pos.column : pos.column;

          // Inspect same statement prefix for assigned variable name.
          const lookbackStart = Math.max(0, i - 160);
          let prefix = source.slice(lookbackStart, i);
          const boundaryIdx = Math.max(
            prefix.lastIndexOf(";"),
            prefix.lastIndexOf("{"),
            prefix.lastIndexOf("}"),
            prefix.lastIndexOf("\n"),
          );
          if (boundaryIdx !== -1) {
            prefix = prefix.slice(boundaryIdx + 1);
          }
          const assignMatch = assignRe.exec(prefix);
          const varName = assignMatch?.[1] ?? null;

          if (varName) {
            const safeVar = escapeRegExp(varName);
            let windowEnd = Math.min(source.length, callEnd + 1200);
            let nlCount = 0;
            for (let k = callEnd; k < windowEnd; k += 1) {
              if (source.charCodeAt(k) === 10) {
                nlCount += 1;
                if (nlCount >= 15) {
                  windowEnd = k;
                  break;
                }
              }
            }
            let forwardWindow = source.slice(callEnd, windowEnd);
            const redeclRe = new RegExp(
              `\\b(?:(?:const|let|var)\\s+${safeVar}\\b|${safeVar}\\s*=\\s*document\\s*\\.\\s*createElement\\b)`,
            );
            const redeclMatch = redeclRe.exec(forwardWindow);
            if (redeclMatch) {
              forwardWindow = forwardWindow.slice(0, redeclMatch.index);
            }

            if (tag === "input") {
              const hiddenTypeRe = new RegExp(
                `\\b${safeVar}\\s*(?:\\.type\\s*=\\s*(["'])hidden\\1|\\.setAttribute\\s*\\(\\s*(["'])type\\2\\s*,\\s*(["'])hidden\\3\\s*\\)|\\.hidden\\s*=\\s*true\\b|\\.setAttribute\\s*\\(\\s*(["'])hidden\\4\\s*,\\s*(["'])(?:|hidden)\\5\\s*\\))`,
                "i",
              );
              if (hiddenTypeRe.test(forwardWindow)) {
                i = callEnd;
                continue;
              }
            }

            const ignoreRe = new RegExp(
              `\\b${safeVar}\\s*(?:\\.setAttribute\\s*\\(\\s*(["'])data-ra-ignore\\1|\\.toggleAttribute\\s*\\(\\s*(["'])data-ra-ignore\\2|\\.dataset\\.raIgnore\\b)`,
            );
            if (ignoreRe.test(forwardWindow)) {
              ignoredCount += 1;
              i = callEnd;
              continue;
            }

            const setAttrKeyRe = new RegExp(
              `\\b${safeVar}\\.setAttribute\\s*\\(\\s*(["'])data-ra-key\\1\\s*,\\s*`,
            );
            const datasetKeyRe = new RegExp(`\\b${safeVar}\\.dataset\\.raKey\\s*=\\s*([^;\\n]+)`);
            const setAttrKeyMatch = setAttrKeyRe.exec(forwardWindow);
            const datasetKeyMatch = datasetKeyRe.exec(forwardWindow);

            let keyExpr: string | null = null;
            if (setAttrKeyMatch) {
              keyExpr = readBalancedArgExpr(
                forwardWindow,
                setAttrKeyMatch.index + setAttrKeyMatch[0].length,
              );
            } else if (datasetKeyMatch) {
              keyExpr = (datasetKeyMatch[1] ?? "").trim();
            }

            interactiveCount += 1;

            if (keyExpr !== null) {
              const pure = extractPureStaticLiteral(keyExpr);
              if (pure === null) {
                findings.push({
                  rule_id: "unsafe-dynamic-ra-key",
                  category: "privacy",
                  severity: "error",
                  message: `Asignacion dinamica de data-ra-key en control dinamico <${tag}>; prohibido por riesgo de fuga PII.`,
                  file: filePath,
                  line: mappedLine,
                  column: mappedCol,
                });
              } else if (!SEMANTIC_KEY_RE.test(pure)) {
                findings.push({
                  rule_id: "invalid-ra-key",
                  category: "privacy",
                  severity: "error",
                  message: `Clave data-ra-key invalida "${pure}" en control dinamico <${tag}>; debe cumplir SemanticKey.`,
                  file: filePath,
                  line: mappedLine,
                  column: mappedCol,
                });
              } else {
                coveredCount += 1;
              }
              i = callEnd;
              continue;
            }

            const nameOrIdPropRe = new RegExp(
              `\\b${safeVar}\\.(?:name|id)\\s*=\\s*(["'])([^"']+)\\1`,
              "g",
            );
            const nameOrIdAttrRe = new RegExp(
              `\\b${safeVar}\\.setAttribute\\s*\\(\\s*(["'])(?:name|id)\\1\\s*,\\s*(["'])([^"']+)\\2\\s*\\)`,
              "g",
            );
            let allowlisted = false;
            let propMatch: RegExpExecArray | null;
            while ((propMatch = nameOrIdPropRe.exec(forwardWindow)) !== null) {
              if (propMatch[2] && isAllowlistedKey(propMatch[2], allowlist)) {
                allowlisted = true;
                break;
              }
            }
            if (!allowlisted) {
              let attrMatch: RegExpExecArray | null;
              while ((attrMatch = nameOrIdAttrRe.exec(forwardWindow)) !== null) {
                if (attrMatch[3] && isAllowlistedKey(attrMatch[3], allowlist)) {
                  allowlisted = true;
                  break;
                }
              }
            }
            if (allowlisted) {
              coveredCount += 1;
              i = callEnd;
              continue;
            }

            findings.push({
              rule_id: "missing-ra-key",
              category: "coverage",
              severity: "warning",
              message: `Control dinamico document.createElement("${tag}") sin data-ra-key ni data-ra-ignore (ni allowlist).`,
              file: filePath,
              line: mappedLine,
              column: mappedCol,
            });
            i = callEnd;
            continue;
          }

          // Inline call without variable assignment: inspect tight statement slice.
          const tightEnd = Math.min(source.length, callEnd + 250);
          let tightSlice = source.slice(callEnd, tightEnd);
          const stmtEnd = tightSlice.search(/[;\n]/);
          if (stmtEnd !== -1) {
            tightSlice = tightSlice.slice(0, stmtEnd);
          }
          if (tightSlice.includes("data-ra-ignore")) {
            ignoredCount += 1;
          } else {
            interactiveCount += 1;
            findings.push({
              rule_id: "missing-ra-key",
              category: "coverage",
              severity: "warning",
              message: `Control dinamico document.createElement("${tag}") sin data-ra-key ni data-ra-ignore (ni allowlist).`,
              file: filePath,
              line: mappedLine,
              column: mappedCol,
            });
          }
          i = callEnd;
          continue;
        }
      }
    }

    i += 1;
  }

  return {
    interactive_elements: interactiveCount,
    covered_elements: coveredCount,
    ignored_elements: ignoredCount,
    findings,
  };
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

function scanMarkupSource(
  source: string,
  filePath: string,
  ext: string,
  allowlist?: UiAllowlistConfig,
  lineOffset = 0,
  firstLineColOffset = 0,
): {
  interactive_elements: number;
  covered_elements: number;
  ignored_elements: number;
  findings: AuditFinding[];
} {
  const isMarkupWithScript = ext === ".html" || ext === ".svelte" || ext === ".vue";
  const lineStarts = buildLineStarts(source);
  const findings: AuditFinding[] = [];
  const mapPos = (pos: { line: number; column: number }): { line: number; column: number } => ({
    line: lineOffset + pos.line,
    column: pos.line === 1 ? firstLineColOffset + pos.column : pos.column,
  });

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
    const tagPos = mapPos(offsetToLineCol(lineStarts, i));
    i = parsed.endOffset;

    const hasSelfIgnore = parsed.attrs.some((a) => a.name.toLowerCase() === "data-ra-ignore");
    const ancestorIgnored = openStack.some((entry) => entry.ignored);
    const effectiveIgnored = hasSelfIgnore || ancestorIgnored;

    if (isMarkupWithScript && (lowerTag === "script" || lowerTag === "style") && !parsed.selfClosing) {
      const bodyStart = i;
      const blockEnd = skipRawBlock(source, i, lowerTag);
      if (ext === ".html" && lowerTag === "script" && !effectiveIgnored) {
        const closeTagMatch = /<\/script\s*>/i.exec(source.slice(bodyStart, blockEnd));
        const bodyEnd = closeTagMatch ? bodyStart + closeTagMatch.index : blockEnd;
        const scriptBody = source.slice(bodyStart, bodyEnd);
        if (scriptBody.includes("document.createElement")) {
          const scriptPos = offsetToLineCol(lineStarts, bodyStart);
          const dynamicRes = scanVanillaDynamicControls(
            scriptBody,
            filePath,
            allowlist,
            lineOffset + scriptPos.line - 1,
            scriptPos.line === 1 ? firstLineColOffset + scriptPos.column - 1 : scriptPos.column - 1,
          );
          interactiveCount += dynamicRes.interactive_elements;
          coveredCount += dynamicRes.covered_elements;
          ignoredCount += dynamicRes.ignored_elements;
          findings.push(...dynamicRes.findings);
        }
      }
      i = blockEnd;
      continue;
    }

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
      const mappedAttr = mapPos({ line: keyAttr.line, column: keyAttr.column });
      const evaluation = isDynamicRaKeyValue(keyAttr, ext);
      if (evaluation.dynamic) {
        hasInvalidOrDynamicRaKey = true;
        findings.push({
          rule_id: "unsafe-dynamic-ra-key",
          category: "privacy",
          severity: "error",
          message: `Atributo "${keyAttr.name}" dinamico o interpolado en <${parsed.tagName}>; prohibido por riesgo de fuga PII.`,
          file: filePath,
          line: mappedAttr.line,
          column: mappedAttr.column,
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
          line: mappedAttr.line,
          column: mappedAttr.column,
        });
      } else {
        hasValidStaticRaKey = true;
      }
    }

    // Check if element is critical interactive.
    const typeAttr = parsed.attrs.find((a) => a.name.toLowerCase() === "type");
    const hasHiddenBooleanAttr = parsed.attrs.some((a) => {
      if (a.name.toLowerCase() !== "hidden") {
        return false;
      }
      if (a.kind === "bare") {
        return true;
      }
      return (
        a.kind === "quoted" &&
        (a.rawValue === "" || a.rawValue?.toLowerCase() === "hidden")
      );
    });
    const isHiddenInput =
      lowerTag === "input" &&
      ((typeAttr?.kind === "quoted" && typeAttr.rawValue?.toLowerCase() === "hidden") ||
        hasHiddenBooleanAttr);
    const hasButtonRole = parsed.attrs.some(
      (a) =>
        a.name.toLowerCase() === "role" &&
        a.kind === "quoted" &&
        a.rawValue?.toLowerCase() === "button",
    );
    const hasInteractiveEvent = parsed.attrs.some((a) => isInteractiveEventAttr(a.name));
    const hasNavLinkAttr = parsed.attrs.some((a) => NAV_LINK_ATTRS.has(a.name.toLowerCase()));
    const isInteractiveNavWrapper =
      NAV_WRAPPER_TAGS.has(lowerTag) && (hasNavLinkAttr || hasInteractiveEvent);

    const isInteractive =
      !isHiddenInput &&
      (INTERACTIVE_TAGS.has(lowerTag) ||
        isInteractiveNavWrapper ||
        hasButtonRole ||
        hasInteractiveEvent);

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
  if (ext === ".ts") {
    let interactive = 0;
    let covered = 0;
    let ignored = 0;
    const findings: AuditFinding[] = [];
    const templates = extractAngularInlineTemplates(source);
    for (const tpl of templates) {
      const res = scanMarkupSource(
        tpl.template,
        filePath,
        ".html",
        allowlist,
        tpl.lineOffset,
        tpl.firstLineColOffset,
      );
      interactive += res.interactive_elements;
      covered += res.covered_elements;
      ignored += res.ignored_elements;
      findings.push(...res.findings);
    }
    const dynamicRes = scanVanillaDynamicControls(source, filePath, allowlist);
    interactive += dynamicRes.interactive_elements;
    covered += dynamicRes.covered_elements;
    ignored += dynamicRes.ignored_elements;
    findings.push(...dynamicRes.findings);
    return {
      interactive_elements: interactive,
      covered_elements: covered,
      ignored_elements: ignored,
      findings,
    };
  }
  if (ext === ".js" || ext === ".mjs") {
    return scanVanillaDynamicControls(source, filePath, allowlist);
  }
  return scanMarkupSource(source, filePath, ext, allowlist);
}

function isCandidateUiFile(filePath: string): boolean {
  const lower = filePath.toLowerCase();
  const ext = extname(lower);
  if (MARKUP_UI_EXTENSIONS.has(ext)) {
    return true;
  }
  if (SCRIPT_UI_EXTENSIONS.has(ext)) {
    if (lower.endsWith(".d.ts") || TEST_SCRIPT_RE.test(lower)) {
      return false;
    }
    return true;
  }
  return false;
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
    if (isCandidateUiFile(realTarget)) {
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
    } else if (childInfo.isFile() && isCandidateUiFile(childReal)) {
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

  let filesScanned = 0;
  let interactive = 0;
  let covered = 0;
  let ignored = 0;
  const findings: AuditFinding[] = [];

  for (const file of files) {
    const ext = extname(file).toLowerCase();
    const content = await readFile(file, "utf8");
    if (ext === ".ts") {
      const templates = extractAngularInlineTemplates(content);
      const dynamicRes = scanVanillaDynamicControls(content, file, options.allowlist);
      const hasRelevantContent =
        templates.length > 0 ||
        dynamicRes.interactive_elements > 0 ||
        dynamicRes.ignored_elements > 0;
      if (!hasRelevantContent) {
        continue;
      }
      filesScanned += 1;
      for (const tpl of templates) {
        const res = scanMarkupSource(
          tpl.template,
          file,
          ".html",
          options.allowlist,
          tpl.lineOffset,
          tpl.firstLineColOffset,
        );
        interactive += res.interactive_elements;
        covered += res.covered_elements;
        ignored += res.ignored_elements;
        findings.push(...res.findings);
      }
      interactive += dynamicRes.interactive_elements;
      covered += dynamicRes.covered_elements;
      ignored += dynamicRes.ignored_elements;
      findings.push(...dynamicRes.findings);
      continue;
    }
    if (ext === ".js" || ext === ".mjs") {
      const dynamicRes = scanVanillaDynamicControls(content, file, options.allowlist);
      if (dynamicRes.interactive_elements === 0 && dynamicRes.ignored_elements === 0) {
        continue;
      }
      filesScanned += 1;
      interactive += dynamicRes.interactive_elements;
      covered += dynamicRes.covered_elements;
      ignored += dynamicRes.ignored_elements;
      findings.push(...dynamicRes.findings);
      continue;
    }

    filesScanned += 1;
    const result = scanMarkupSource(content, file, ext, options.allowlist);
    interactive += result.interactive_elements;
    covered += result.covered_elements;
    ignored += result.ignored_elements;
    findings.push(...result.findings);
  }

  const coveragePct =
    interactive === 0 ? 100 : Math.round((covered / interactive) * 10000) / 100;

  return {
    files_scanned: filesScanned,
    interactive_elements: interactive,
    covered_elements: covered,
    ignored_elements: ignored,
    coverage_pct: coveragePct,
    findings,
  };
}
