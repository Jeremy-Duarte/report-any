import type {
  DomEventLike,
  DomEventTargetLike,
  DomKeyOnlyRecorderOptions,
  KeyResolverElement,
  RecorderContext,
  RecorderPlugin,
} from "../types.js";

// This recorder NEVER accesses value, defaultValue, valueAsNumber, valueAsDate, checked,
// selectedOptions, innerText, textContent, innerHTML, outerHTML, placeholder, title,
// ariaLabel, dataset, event.data, event.key, event.code, getSelection(), FormData, or clipboardData.

const DEFAULT_DOM_EVENTS: readonly ("click" | "input" | "change" | "submit")[] = [
  "click",
  "input",
  "change",
  "submit",
];

function isKeyResolverElement(value: unknown): value is KeyResolverElement {
  if (value === null || typeof value !== "object") {
    return false;
  }
  const candidate = value as Record<string, unknown>;
  return (
    typeof candidate.tagName === "string" &&
    typeof candidate.getAttribute === "function" &&
    typeof candidate.closest === "function"
  );
}

function mapDomAction(eventType: string): string {
  if (eventType === "click") {
    return "click";
  }
  if (eventType === "submit") {
    return "submit";
  }
  return "input.interacted";
}

export class DomKeyOnlyRecorder implements RecorderPlugin {
  public readonly name = "dom-key-only";
  private readonly explicitTarget: DomEventTargetLike | EventTarget | undefined;
  private readonly events: readonly ("click" | "input" | "change" | "submit")[];
  private readonly capture: boolean;
  private activeTarget: DomEventTargetLike | null = null;
  private listeners: Array<{ type: string; listener: (event: DomEventLike) => void }> = [];

  constructor(options: DomKeyOnlyRecorderOptions = {}) {
    this.explicitTarget = options.target;
    this.events = options.events ?? DEFAULT_DOM_EVENTS;
    this.capture = options.capture ?? true;
  }

  start(ctx: RecorderContext): void {
    if (this.activeTarget !== null) {
      return;
    }

    const rawTarget =
      this.explicitTarget ?? (typeof globalThis.document !== "undefined" ? globalThis.document : undefined);
    if (!rawTarget) {
      return;
    }

    const target = rawTarget as DomEventTargetLike;
    this.activeTarget = target;
    this.listeners = [];

    for (const eventType of this.events) {
      const listener = (event: DomEventLike) => {
        if (event === null || typeof event !== "object") {
          return;
        }
        const eventTarget = event.target;
        if (!isKeyResolverElement(eventTarget)) {
          return;
        }
        const resolved = ctx.resolveTargetKey(eventTarget);
        if (resolved === null) {
          return;
        }
        ctx.record({
          type: "ui",
          action: mapDomAction(eventType),
          target_key: resolved.target_key,
          target_source: resolved.target_source,
        });
      };

      target.addEventListener(eventType, listener, { capture: this.capture, passive: true });
      this.listeners.push({ type: eventType, listener });
    }
  }

  stop(): void {
    if (this.activeTarget === null) {
      return;
    }
    const target = this.activeTarget;
    for (const { type, listener } of this.listeners) {
      target.removeEventListener(type, listener, { capture: this.capture });
    }
    this.listeners = [];
    this.activeTarget = null;
  }
}
