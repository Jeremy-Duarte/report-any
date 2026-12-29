export class FakeEvent {
  public readonly type: string;
  public readonly bubbles: boolean;
  public readonly composed: boolean;
  public readonly cancelable: boolean;
  public defaultPrevented = false;
  public target: unknown = null;
  public currentTarget: unknown = null;
  private path: unknown[] = [];

  constructor(
    type: string,
    init: { bubbles?: boolean; composed?: boolean; cancelable?: boolean } = {},
  ) {
    this.type = type;
    this.bubbles = init.bubbles ?? false;
    this.composed = init.composed ?? false;
    this.cancelable = init.cancelable ?? true;
  }

  preventDefault(): void {
    if (this.cancelable) {
      this.defaultPrevented = true;
    }
  }

  composedPath(): unknown[] {
    return [...this.path];
  }

  _setPath(path: unknown[]): void {
    this.path = path;
  }
}

export class FakeCustomEvent<T = unknown> extends FakeEvent {
  public readonly detail: T;

  constructor(
    type: string,
    init: { bubbles?: boolean; composed?: boolean; cancelable?: boolean; detail?: T } = {},
  ) {
    super(type, init);
    this.detail = init.detail as T;
  }
}

export class FakeKeyboardEvent extends FakeEvent {
  public readonly key: string;
  public readonly ctrlKey: boolean;
  public readonly metaKey: boolean;
  public readonly shiftKey: boolean;
  public readonly altKey: boolean;

  constructor(
    type: string,
    init: {
      key: string;
      ctrlKey?: boolean;
      metaKey?: boolean;
      shiftKey?: boolean;
      altKey?: boolean;
      bubbles?: boolean;
      composed?: boolean;
      cancelable?: boolean;
    },
  ) {
    super(type, {
      bubbles: init.bubbles ?? true,
      composed: init.composed ?? true,
      cancelable: init.cancelable ?? true,
    });
    this.key = init.key;
    this.ctrlKey = init.ctrlKey ?? false;
    this.metaKey = init.metaKey ?? false;
    this.shiftKey = init.shiftKey ?? false;
    this.altKey = init.altKey ?? false;
  }
}

type Listener = (event: FakeEvent) => void;

class FakeEventTarget {
  private readonly listeners = new Map<string, Set<Listener>>();

  addEventListener(type: string, listener: Listener): void {
    let set = this.listeners.get(type);
    if (!set) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add(listener);
  }

  removeEventListener(type: string, listener: Listener): void {
    this.listeners.get(type)?.delete(listener);
  }

  listenerCount(type?: string): number {
    if (type !== undefined) {
      return this.listeners.get(type)?.size ?? 0;
    }
    let total = 0;
    for (const set of this.listeners.values()) {
      total += set.size;
    }
    return total;
  }

  protected invokeListeners(event: FakeEvent): void {
    event.currentTarget = this;
    const set = this.listeners.get(event.type);
    if (!set) {
      return;
    }
    for (const listener of Array.from(set)) {
      listener(event);
    }
  }

  dispatchEvent(event: FakeEvent): boolean {
    if (event.target === null) {
      event.target = this;
    }
    const path = this._buildDispatchPath(event.composed);
    event._setPath(path);

    for (const node of path) {
      if (node instanceof FakeEventTarget) {
        node.invokeListeners(event);
      }
      if (!event.bubbles && node === this) {
        break;
      }
    }
    return !event.defaultPrevented;
  }

  protected _buildDispatchPath(_composed: boolean): unknown[] {
    return [this];
  }
}

function matchesSimpleSelector(el: FakeElement, selector: string): boolean {
  let remaining = selector.trim();
  if (remaining.length === 0) {
    return false;
  }

  const negations: string[] = [];
  remaining = remaining.replace(/:not\(([^)]+)\)/g, (_, inner: string) => {
    negations.push(inner.trim());
    return "";
  });

  const attrMatches: Array<{ name: string; value?: string }> = [];
  remaining = remaining.replace(
    /\[([a-zA-Z0-9_-]+)(?:=(?:"([^"]*)"|'([^']*)'|([^\]]+)))?\]/g,
    (_, name: string, dq?: string, sq?: string, bare?: string) => {
      const value = dq ?? sq ?? bare;
      if (value !== undefined) {
        attrMatches.push({ name, value });
      } else {
        attrMatches.push({ name });
      }
      return "";
    },
  );

  const idMatches: string[] = [];
  remaining = remaining.replace(/#([a-zA-Z0-9_-]+)/g, (_, id: string) => {
    idMatches.push(id);
    return "";
  });

  const classMatches: string[] = [];
  remaining = remaining.replace(/\.([a-zA-Z0-9_-]+)/g, (_, cls: string) => {
    classMatches.push(cls);
    return "";
  });

  const tagPart = remaining.trim().toLowerCase();
  if (tagPart.length > 0 && tagPart !== "*" && el.tagName.toLowerCase() !== tagPart) {
    return false;
  }

  for (const id of idMatches) {
    if (el.getAttribute("id") !== id) {
      return false;
    }
  }

  if (classMatches.length > 0) {
    const tokens = (el.getAttribute("class") ?? "").split(/\s+/).filter(Boolean);
    for (const cls of classMatches) {
      if (!tokens.includes(cls)) {
        return false;
      }
    }
  }

  for (const attr of attrMatches) {
    if (!el.hasAttribute(attr.name)) {
      return false;
    }
    if (attr.value !== undefined && el.getAttribute(attr.name) !== attr.value) {
      return false;
    }
  }

  for (const neg of negations) {
    if (matchesSimpleSelector(el, neg)) {
      return false;
    }
  }

  return true;
}

function matchesSelectorList(el: FakeElement, selectorList: string): boolean {
  return selectorList
    .split(",")
    .map((part) => part.trim())
    .some((part) => matchesSimpleSelector(el, part));
}

function collectDescendants(root: { childNodes: FakeElement[] }, selectorList: string): FakeElement[] {
  const out: FakeElement[] = [];
  const visit = (node: FakeElement): void => {
    if (matchesSelectorList(node, selectorList)) {
      out.push(node);
    }
    for (const child of node.childNodes) {
      visit(child);
    }
  };
  for (const child of root.childNodes) {
    visit(child);
  }
  return out;
}

export class FakeShadowRoot extends FakeEventTarget {
  public readonly mode: "open" | "closed";
  public readonly host: FakeElement;
  public readonly childNodes: FakeElement[] = [];
  public activeElement: FakeElement | null = null;

  constructor(host: FakeElement, mode: "open" | "closed") {
    super();
    this.host = host;
    this.mode = mode;
  }

  get firstChild(): FakeElement | null {
    return this.childNodes[0] ?? null;
  }

  appendChild<T extends FakeElement>(node: T): T {
    node.parentNode = this;
    node.parentElement = null;
    this.childNodes.push(node);
    if (this.host.isConnected) {
      node._setConnected(true);
    }
    return node;
  }

  removeChild<T extends FakeElement>(node: T): T {
    const idx = this.childNodes.indexOf(node);
    if (idx !== -1) {
      this.childNodes.splice(idx, 1);
      node.parentNode = null;
      node.parentElement = null;
      if (this.activeElement === node) {
        this.activeElement = null;
      }
      node._setConnected(false);
    }
    return node;
  }

  querySelector(selector: string): FakeElement | null {
    return this.querySelectorAll(selector)[0] ?? null;
  }

  querySelectorAll(selector: string): FakeElement[] {
    return collectDescendants(this, selector);
  }

  protected override _buildDispatchPath(composed: boolean): unknown[] {
    if (!composed) {
      return [this];
    }
    return [this, ...this.host._getHostChain()];
  }
}

export class FakeElement extends FakeEventTarget {
  public tagName: string;
  public ownerDocument: FakeDocument;
  public parentNode: FakeElement | FakeShadowRoot | null = null;
  public parentElement: FakeElement | null = null;
  public readonly childNodes: FakeElement[] = [];
  public shadowRoot: FakeShadowRoot | null = null;
  public isConnected = false;

  private readonly attributes = new Map<string, string>();
  private _textContent = "";
  public value = "";
  public disabled = false;
  public selected = false;

  constructor(tagName = "div", ownerDocument?: FakeDocument) {
    super();
    this.tagName = tagName.toUpperCase();
    this.ownerDocument = ownerDocument ?? (globalThis.document as unknown as FakeDocument);
  }

  get firstChild(): FakeElement | null {
    return this.childNodes[0] ?? null;
  }

  get textContent(): string {
    if (this.childNodes.length === 0) {
      return this._textContent;
    }
    return this._textContent + this.childNodes.map((child) => child.textContent).join("");
  }

  set textContent(value: string) {
    this.childNodes.length = 0;
    this._textContent = String(value);
  }

  get innerHTML(): string {
    throw new Error("XSS_GUARD: reading innerHTML is forbidden in frame tests");
  }

  set innerHTML(_value: string) {
    throw new Error("XSS_GUARD: assigning innerHTML is forbidden in frame");
  }

  get outerHTML(): string {
    throw new Error("XSS_GUARD: reading outerHTML is forbidden in frame tests");
  }

  set outerHTML(_value: string) {
    throw new Error("XSS_GUARD: assigning outerHTML is forbidden in frame");
  }

  attachShadow(init: { mode: "open" | "closed" }): FakeShadowRoot {
    const shadow = new FakeShadowRoot(this, init.mode);
    if (init.mode === "open") {
      this.shadowRoot = shadow;
    }
    return shadow;
  }

  setAttribute(name: string, value: string): void {
    const key = name.toLowerCase();
    const oldValue = this.attributes.get(key) ?? null;
    const nextValue = String(value);
    this.attributes.set(key, nextValue);
    if (key === "disabled") {
      this.disabled = true;
    }
    this._notifyAttributeChanged(key, oldValue, nextValue);
  }

  getAttribute(name: string): string | null {
    const key = name.toLowerCase();
    return this.attributes.has(key) ? (this.attributes.get(key) ?? null) : null;
  }

  hasAttribute(name: string): boolean {
    return this.attributes.has(name.toLowerCase());
  }

  removeAttribute(name: string): void {
    const key = name.toLowerCase();
    const oldValue = this.attributes.get(key) ?? null;
    if (this.attributes.delete(key)) {
      if (key === "disabled") {
        this.disabled = false;
      }
      this._notifyAttributeChanged(key, oldValue, null);
    }
  }

  private _notifyAttributeChanged(
    name: string,
    oldValue: string | null,
    newValue: string | null,
  ): void {
    const ctor = this.constructor as { observedAttributes?: readonly string[] };
    const observed = ctor.observedAttributes;
    const callback = (
      this as {
        attributeChangedCallback?: (
          attr: string,
          prev: string | null,
          next: string | null,
        ) => void;
      }
    ).attributeChangedCallback;
    if (observed?.includes(name) && typeof callback === "function") {
      callback.call(this, name, oldValue, newValue);
    }
  }

  appendChild<T extends FakeElement>(node: T): T {
    node.parentNode = this;
    node.parentElement = this;
    this.childNodes.push(node);
    if (this.isConnected) {
      node._setConnected(true);
    }
    return node;
  }

  removeChild<T extends FakeElement>(node: T): T {
    const idx = this.childNodes.indexOf(node);
    if (idx !== -1) {
      this.childNodes.splice(idx, 1);
      node.parentNode = null;
      node.parentElement = null;
      node._setConnected(false);
    }
    return node;
  }

  remove(): void {
    if (this.parentNode) {
      this.parentNode.removeChild(this);
    }
  }

  closest(selector: string): FakeElement | null {
    let current: FakeElement | null = this;
    while (current) {
      if (matchesSelectorList(current, selector)) {
        return current;
      }
      current = current.parentElement;
    }
    return null;
  }

  querySelector(selector: string): FakeElement | null {
    return this.querySelectorAll(selector)[0] ?? null;
  }

  querySelectorAll(selector: string): FakeElement[] {
    return collectDescendants(this, selector);
  }

  focus(): void {
    const owner = this.ownerDocument;
    if (this.parentNode instanceof FakeShadowRoot) {
      this.parentNode.activeElement = this;
      owner.activeElement = this.parentNode.host;
      return;
    }
    let root: FakeElement | FakeShadowRoot | null = this.parentNode;
    while (root) {
      if (root instanceof FakeShadowRoot) {
        root.activeElement = this;
        owner.activeElement = root.host;
        return;
      }
      root = root.parentNode;
    }
    owner.activeElement = this;
  }

  click(): void {
    this.dispatchEvent(new FakeEvent("click", { bubbles: true, composed: true }));
  }

  _setConnected(next: boolean): void {
    if (this.isConnected === next) {
      return;
    }
    this.isConnected = next;
    if (next) {
      const cb = (this as { connectedCallback?: () => void }).connectedCallback;
      if (typeof cb === "function") {
        cb.call(this);
      }
    } else {
      const cb = (this as { disconnectedCallback?: () => void }).disconnectedCallback;
      if (typeof cb === "function") {
        cb.call(this);
      }
    }
    for (const child of this.childNodes) {
      child._setConnected(next);
    }
    if (this.shadowRoot) {
      for (const child of this.shadowRoot.childNodes) {
        child._setConnected(next);
      }
    }
  }

  _getHostChain(): unknown[] {
    const chain: unknown[] = [];
    let current: FakeElement | FakeShadowRoot | null = this;
    while (current) {
      chain.push(current);
      if (current instanceof FakeShadowRoot) {
        current = current.host;
      } else {
        current = current.parentNode;
      }
    }
    chain.push(this.ownerDocument);
    if (this.ownerDocument.defaultView) {
      chain.push(this.ownerDocument.defaultView);
    }
    return chain;
  }

  protected override _buildDispatchPath(composed: boolean): unknown[] {
    if (!composed) {
      const path: unknown[] = [];
      let current: FakeElement | FakeShadowRoot | null = this;
      while (current) {
        path.push(current);
        if (current instanceof FakeShadowRoot) {
          break;
        }
        current = current.parentNode;
      }
      if (!(path[path.length - 1] instanceof FakeShadowRoot)) {
        path.push(this.ownerDocument);
        if (this.ownerDocument.defaultView) {
          path.push(this.ownerDocument.defaultView);
        }
      }
      return path;
    }
    return this._getHostChain();
  }
}

export class FakeCustomElementRegistry {
  private readonly defs = new Map<string, new () => FakeElement>();

  define(name: string, ctor: new () => FakeElement): void {
    const key = name.toLowerCase();
    if (this.defs.has(key)) {
      throw new Error(`Custom element "${key}" is already defined`);
    }
    this.defs.set(key, ctor);
  }

  get(name: string): (new () => FakeElement) | undefined {
    return this.defs.get(name.toLowerCase());
  }
}

export class FakeDocument extends FakeEventTarget {
  public readonly registry: FakeCustomElementRegistry;
  public readonly body: FakeElement;
  public readonly documentElement: FakeElement;
  public activeElement: FakeElement | null = null;
  public defaultView: FakeWindow | null = null;

  constructor(registry: FakeCustomElementRegistry) {
    super();
    this.registry = registry;
    this.documentElement = new FakeElement("html", this);
    this.documentElement.isConnected = true;
    this.body = new FakeElement("body", this);
    this.documentElement.appendChild(this.body);
  }

  createElement(tagName: string): FakeElement {
    const lower = tagName.toLowerCase();
    const Ctor = this.registry.get(lower);
    if (Ctor) {
      const instance = new Ctor();
      instance.tagName = lower.toUpperCase();
      instance.ownerDocument = this;
      return instance;
    }
    return new FakeElement(lower, this);
  }

  protected override _buildDispatchPath(): unknown[] {
    return this.defaultView ? [this, this.defaultView] : [this];
  }
}

export class FakeWindow extends FakeEventTarget {
  public readonly document: FakeDocument;
  public readonly customElements: FakeCustomElementRegistry;

  constructor(document: FakeDocument, customElements: FakeCustomElementRegistry) {
    super();
    this.document = document;
    this.customElements = customElements;
  }
}

export interface InstalledDomHarness {
  window: FakeWindow;
  document: FakeDocument;
  customElements: FakeCustomElementRegistry;
  cleanup(): void;
}

export function installDomHarness(): InstalledDomHarness {
  const customElements = new FakeCustomElementRegistry();
  const document = new FakeDocument(customElements);
  const window = new FakeWindow(document, customElements);
  document.defaultView = window;

  const g = globalThis as Record<string, unknown>;
  const previous = {
    window: g.window,
    document: g.document,
    HTMLElement: g.HTMLElement,
    Element: g.Element,
    Event: g.Event,
    CustomEvent: g.CustomEvent,
    KeyboardEvent: g.KeyboardEvent,
    customElements: g.customElements,
  };

  g.window = window;
  g.document = document;
  g.HTMLElement = FakeElement;
  g.Element = FakeElement;
  g.Event = FakeEvent;
  g.CustomEvent = FakeCustomEvent;
  g.KeyboardEvent = FakeKeyboardEvent;
  g.customElements = customElements;

  return {
    window,
    document,
    customElements,
    cleanup() {
      for (const [k, v] of Object.entries(previous)) {
        if (v === undefined) {
          delete g[k];
        } else {
          g[k] = v;
        }
      }
    },
  };
}
