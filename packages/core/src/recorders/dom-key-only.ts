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

const NON_TEXT_INPUT_TYPES = new Set([
  "checkbox",
  "radio",
  "button",
  "submit",
  "reset",
  "image",
  "file",
  "hidden",
]);

function isTextLikeControl(el: KeyResolverElement): boolean {
  const tag = el.tagName.toLowerCase();
  if (tag === "textarea") {
    return true;
  }
  if (tag === "input") {
    const inputType = (el.getAttribute("type") ?? "text").trim().toLowerCase();
    return inputType.length === 0 || !NON_TEXT_INPUT_TYPES.has(inputType);
  }
  const contentEditable = el.getAttribute("contenteditable");
  return contentEditable !== null && contentEditable.toLowerCase() !== "false";
}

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
  private lastInteraction: {
    eventType: "click" | "input" | "change" | "submit";
    element: KeyResolverElement;
    targetKey: string;
  } | null = null;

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
    this.lastInteraction = null;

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

        const isSameControl =
          this.lastInteraction !== null &&
          (this.lastInteraction.element === eventTarget ||
            this.lastInteraction.targetKey === resolved.target_key);

        // Coalesce consecutive input + change on the same control (and consecutive input events on text-like controls).
        if (
          eventType === "change" &&
          isSameControl &&
          this.lastInteraction?.eventType === "input" &&
          isTextLikeControl(eventTarget)
        ) {
          this.lastInteraction = {
            eventType: "change",
            element: eventTarget,
            targetKey: resolved.target_key,
          };
          return;
        }
        if (
          eventType === "input" &&
          isSameControl &&
          this.lastInteraction?.eventType === "input" &&
          isTextLikeControl(eventTarget)
        ) {
          this.lastInteraction = {
            eventType: "input",
            element: eventTarget,
            targetKey: resolved.target_key,
          };
          return;
        }

        this.lastInteraction = {
          eventType,
          element: eventTarget,
          targetKey: resolved.target_key,
        };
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
    this.lastInteraction = null;
    this.activeTarget = null;
  }
}
