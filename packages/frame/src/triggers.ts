export const DEFAULT_SHORTCUT = "Mod+Shift+B";

export type ShortcutPlatform = "mac" | "other";

export interface ParsedShortcut {
  readonly mod: boolean;
  readonly ctrl: boolean;
  readonly meta: boolean;
  readonly shift: boolean;
  readonly alt: boolean;
  readonly key: string;
}

export interface KeyboardEventLike {
  readonly key: string;
  readonly ctrlKey?: boolean;
  readonly metaKey?: boolean;
  readonly shiftKey?: boolean;
  readonly altKey?: boolean;
  readonly defaultPrevented?: boolean;
  readonly target?: unknown;
  preventDefault?(): void;
  composedPath?(): readonly unknown[];
}

export interface KeyboardEventTargetLike {
  addEventListener(type: string, listener: (event: KeyboardEventLike) => void): void;
  removeEventListener(type: string, listener: (event: KeyboardEventLike) => void): void;
}

export interface DocumentActiveElementLike {
  readonly activeElement?: unknown;
}

export interface BindGlobalShortcutOptions {
  shortcut?: string;
  target?: KeyboardEventTargetLike;
  document?: DocumentActiveElementLike;
  platform?: ShortcutPlatform;
  onTrigger: (event: KeyboardEventLike) => void;
}

export function parseShortcut(shortcut: string): ParsedShortcut | null {
  const trimmed = shortcut.trim();
  if (trimmed.length === 0 || trimmed.toLowerCase() === "none") {
    return null;
  }

  const parts = trimmed.split("+");
  let mod = false;
  let ctrl = false;
  let meta = false;
  let shift = false;
  let alt = false;
  let key: string | null = null;

  for (const rawPart of parts) {
    const token = rawPart.trim().toLowerCase();
    if (token.length === 0) {
      return null;
    }

    switch (token) {
      case "mod":
        mod = true;
        break;
      case "ctrl":
      case "control":
        ctrl = true;
        break;
      case "meta":
      case "cmd":
      case "command":
        meta = true;
        break;
      case "shift":
        shift = true;
        break;
      case "alt":
      case "option":
        alt = true;
        break;
      default:
        if (key !== null) {
          return null;
        }
        key = token;
        break;
    }
  }

  if (key === null) {
    return null;
  }

  return { mod, ctrl, meta, shift, alt, key };
}

export function detectShortcutPlatform(nav?: {
  platform?: string;
  userAgent?: string;
}): ShortcutPlatform {
  const source =
    nav ?? (typeof globalThis.navigator !== "undefined" ? globalThis.navigator : undefined);
  if (!source) {
    return "other";
  }

  const hint = `${source.platform ?? ""} ${source.userAgent ?? ""}`;
  return /mac|iphone|ipad|ipod/i.test(hint) ? "mac" : "other";
}

export function matchesShortcut(
  event: KeyboardEventLike,
  parsed: ParsedShortcut,
  platform: ShortcutPlatform,
): boolean {
  if (event.defaultPrevented) {
    return false;
  }

  if (typeof event.key !== "string" || event.key.length === 0) {
    return false;
  }

  const expectedCtrl = parsed.ctrl || (parsed.mod && platform !== "mac");
  const expectedMeta = parsed.meta || (parsed.mod && platform === "mac");

  return (
    Boolean(event.ctrlKey) === expectedCtrl &&
    Boolean(event.metaKey) === expectedMeta &&
    Boolean(event.shiftKey) === parsed.shift &&
    Boolean(event.altKey) === parsed.alt &&
    event.key.toLowerCase() === parsed.key
  );
}

interface InspectableNode {
  closest?(selector: string): unknown;
  hasAttribute?(name: string): boolean;
  getAttribute?(name: string): string | null;
  readonly parentElement?: unknown;
  readonly parentNode?: unknown;
  readonly host?: unknown;
  readonly shadowRoot?: { readonly activeElement?: unknown } | null;
}

function hasIgnoreMarker(node: InspectableNode): boolean {
  if (typeof node.hasAttribute === "function" && node.hasAttribute("data-ra-ignore")) {
    return true;
  }
  if (typeof node.getAttribute === "function" && node.getAttribute("data-ra-ignore") !== null) {
    return true;
  }
  if (typeof node.closest === "function" && node.closest("[data-ra-ignore]") !== null) {
    return true;
  }
  return false;
}

function isNodeWithinIgnore(start: unknown, visited: Set<object>): boolean {
  let current: unknown = start;
  while (current !== null && typeof current === "object") {
    if (visited.has(current)) {
      return false;
    }
    visited.add(current);

    const node = current as InspectableNode;
    if (hasIgnoreMarker(node)) {
      return true;
    }

    current = node.parentElement ?? node.parentNode ?? node.host ?? null;
  }
  return false;
}

function getDeepActiveElement(doc: DocumentActiveElementLike | undefined): unknown[] {
  const activeChain: unknown[] = [];
  let current: unknown = doc?.activeElement ?? null;
  const seen = new Set<object>();

  while (current !== null && typeof current === "object" && !seen.has(current)) {
    seen.add(current);
    activeChain.push(current);
    const shadowActive = (current as InspectableNode).shadowRoot?.activeElement ?? null;
    current = shadowActive;
  }

  return activeChain;
}

export function isTargetIgnored(
  target: unknown,
  doc?: DocumentActiveElementLike,
  composedPath?: readonly unknown[],
): boolean {
  const visited = new Set<object>();

  if (target !== null && target !== undefined && isNodeWithinIgnore(target, visited)) {
    return true;
  }

  for (const active of getDeepActiveElement(doc)) {
    if (isNodeWithinIgnore(active, visited)) {
      return true;
    }
  }

  if (Array.isArray(composedPath)) {
    for (const entry of composedPath) {
      if (isNodeWithinIgnore(entry, visited)) {
        return true;
      }
    }
  }

  return false;
}

export function bindGlobalShortcut(options: BindGlobalShortcutOptions): () => void {
  const parsed = parseShortcut(options.shortcut ?? DEFAULT_SHORTCUT);
  if (!parsed) {
    return () => {};
  }

  const target: KeyboardEventTargetLike | undefined =
    options.target ??
    (typeof globalThis.window !== "undefined"
      ? (globalThis.window as unknown as KeyboardEventTargetLike)
      : typeof globalThis.document !== "undefined"
        ? (globalThis.document as unknown as KeyboardEventTargetLike)
        : undefined);

  if (!target) {
    return () => {};
  }

  const doc: DocumentActiveElementLike | undefined =
    options.document ??
    (typeof globalThis.document !== "undefined"
      ? (globalThis.document as unknown as DocumentActiveElementLike)
      : undefined);

  const platform = options.platform ?? detectShortcutPlatform();

  const listener = (event: KeyboardEventLike): void => {
    if (!matchesShortcut(event, parsed, platform)) {
      return;
    }

    const path = typeof event.composedPath === "function" ? event.composedPath() : undefined;
    if (isTargetIgnored(event.target, doc, path)) {
      return;
    }

    event.preventDefault?.();
    options.onTrigger(event);
  };

  target.addEventListener("keydown", listener);

  let active = true;
  return () => {
    if (!active) {
      return;
    }
    active = false;
    target.removeEventListener("keydown", listener);
  };
}
