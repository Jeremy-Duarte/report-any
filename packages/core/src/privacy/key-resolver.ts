import { SEMANTIC_KEY_RE } from "./invariants.js";
import type { KeyResolverConfig, KeyResolverElement, ResolvedTargetKey } from "../types.js";

const EDITABLE_TAGS = new Set(["input", "textarea", "select"]);
const ANONYMOUS_ALLOWED_TAGS = new Set(["button", "a", "form", "dialog", "summary"]);

// This module NEVER reads value, defaultValue, valueAsNumber, valueAsDate, checked,
// selectedOptions, innerText, textContent, innerHTML, outerHTML, placeholder, title,
// ariaLabel, or dataset from DOM elements.

export function isEditableElement(el: KeyResolverElement): boolean {
  const tag = el.tagName.toLowerCase();
  if (EDITABLE_TAGS.has(tag)) {
    return true;
  }
  const contentEditable = el.getAttribute("contenteditable");
  return contentEditable !== null && contentEditable.toLowerCase() !== "false";
}

export function isSensitiveElement(el: KeyResolverElement): boolean {
  if (el.getAttribute("data-ra-sensitive") !== null) {
    return true;
  }

  const inputType = el.getAttribute("type");
  if (inputType !== null && inputType.toLowerCase() === "password") {
    return true;
  }

  const autocomplete = el.getAttribute("autocomplete");
  if (autocomplete !== null) {
    const tokens = autocomplete.toLowerCase().split(/\s+/);
    for (const token of tokens) {
      if (
        token === "one-time-code" ||
        token.startsWith("cc-") ||
        token === "password" ||
        token.endsWith("-password")
      ) {
        return true;
      }
    }
  }

  return false;
}

function isAllowlisted(key: string, config: KeyResolverConfig): boolean {
  if (config.allowed_keys?.includes(key)) {
    return true;
  }
  if (config.allowed_key_prefixes?.some((prefix) => key.startsWith(prefix))) {
    return true;
  }
  return false;
}

export function resolveTargetKey(
  el: KeyResolverElement,
  config: KeyResolverConfig = {},
): ResolvedTargetKey | null {
  // 1. Explicit privacy opt-out drops immediately without trace.
  if (el.closest("[data-ra-ignore]") !== null) {
    return null;
  }

  // 2. Explicit declarative semantic key.
  const keyHost = el.closest("[data-ra-key]");
  if (keyHost !== null) {
    const explicitKey = keyHost.getAttribute("data-ra-key");
    if (explicitKey !== null && SEMANTIC_KEY_RE.test(explicitKey)) {
      return { target_key: explicitKey, target_source: "data-ra-key" };
    }
  }

  // Sensitive fields without explicit data-ra-key are always dropped.
  if (isSensitiveElement(el)) {
    return null;
  }

  // 3. Strict allowlist inspection of name / id attributes only when opted in.
  const policy = config.key_policy ?? "data-attr-only";
  if (policy === "strict-allowlist") {
    const nameAttr = el.getAttribute("name");
    if (nameAttr !== null && SEMANTIC_KEY_RE.test(nameAttr) && isAllowlisted(nameAttr, config)) {
      return { target_key: nameAttr, target_source: "name" };
    }

    const idAttr = el.getAttribute("id");
    if (idAttr !== null && SEMANTIC_KEY_RE.test(idAttr) && isAllowlisted(idAttr, config)) {
      return { target_key: idAttr, target_source: "id" };
    }
  }

  // 4. Default-deny fallback.
  const unkeyed = config.unkeyed_behavior ?? "drop";
  if (unkeyed === "anonymous-tag") {
    if (isEditableElement(el)) {
      return null;
    }
    const tag = el.tagName.toLowerCase();
    if (ANONYMOUS_ALLOWED_TAGS.has(tag)) {
      return { target_key: `unkeyed.${tag}`, target_source: "anonymous" };
    }
  }

  return null;
}
