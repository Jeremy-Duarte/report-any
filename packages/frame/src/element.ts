import type { SemanticKey, TicketRef } from "@report-any/core";
import {
  FrameController,
  MAX_SANITIZED_NOTE_LENGTH,
  type FrameCategoryOption,
  type FramePreviewSnapshot,
  type FrameQueuedSummary,
  type FrameReporterLike,
  type FrameSubmissionSummary,
} from "./controller.js";
import type { FrameLocale, FrameMessages } from "./i18n.js";
import { FRAME_STYLES } from "./styles.js";
import {
  DEFAULT_SHORTCUT,
  bindGlobalShortcut,
  type DocumentActiveElementLike,
  type KeyboardEventLike,
  type KeyboardEventTargetLike,
} from "./triggers.js";

export const DEFAULT_FRAME_TAG = "report-any-frame";

const DIALOG_TITLE_ID = "ra-dialog-title";
const CATEGORY_SELECT_ID = "ra-category-select";
const NOTE_INPUT_ID = "ra-note-input";
const NOTE_WARNING_ID = "ra-note-warning";
const FOCUSABLE_SELECTOR = [
  "button:not([disabled])",
  "select:not([disabled])",
  "textarea:not([disabled])",
  "a[href]",
  '[tabindex]:not([tabindex="-1"]):not([disabled])',
].join(", ");

const BaseHTMLElement: typeof HTMLElement =
  typeof globalThis.HTMLElement === "function"
    ? globalThis.HTMLElement
    : (class {} as unknown as typeof HTMLElement);

export interface FrameOpenEventDetail {
  readonly category: SemanticKey | null;
}

export interface FrameErrorEventDetail {
  readonly message: string;
}

export type FrameQueuedEventDetail = FrameQueuedSummary;

export function isSafeTicketUrl(rawUrl: string | undefined): boolean {
  if (typeof rawUrl !== "string" || rawUrl.length === 0 || rawUrl.length > 512) {
    return false;
  }
  if (/[\s?#]/.test(rawUrl)) {
    return false;
  }

  try {
    const parsed = new URL(rawUrl);
    return (
      parsed.protocol === "https:" &&
      parsed.hostname.length > 0 &&
      parsed.username === "" &&
      parsed.password === "" &&
      parsed.search === "" &&
      parsed.hash === ""
    );
  } catch {
    return false;
  }
}

function parseBooleanShowTrigger(raw: string | null): boolean {
  if (raw === null) {
    return true;
  }
  const normalized = raw.trim().toLowerCase();
  return normalized !== "false" && normalized !== "0";
}

function parseBooleanAllowNote(raw: string | null): boolean {
  if (raw === null) {
    return false;
  }
  const normalized = raw.trim().toLowerCase();
  return normalized !== "false" && normalized !== "0";
}

function getDeepActiveElement(doc: Document | undefined): Element | null {
  if (!doc) {
    return null;
  }
  let current: Element | null = doc.activeElement;
  const seen = new Set<Element>();
  while (current && !seen.has(current)) {
    seen.add(current);
    const next = current.shadowRoot?.activeElement ?? null;
    if (!next) {
      break;
    }
    current = next;
  }
  return current;
}

function focusElement(el: unknown): void {
  if (el !== null && typeof el === "object" && typeof (el as HTMLElement).focus === "function") {
    (el as HTMLElement).focus();
  }
}

export class ReportAnyFrameElement extends BaseHTMLElement {
  static readonly observedAttributes = [
    "locale",
    "show-trigger",
    "shortcut",
    "allow-sanitized-note",
  ] as const;

  private readonly shadow: ShadowRoot;
  private readonly controller: FrameController;

  private reporterRef: FrameReporterLike | null = null;
  private showTriggerState = true;
  private shortcutState = DEFAULT_SHORTCUT;
  private allowNoteState = false;
  private localeState: FrameLocale = "es";
  private messageOverrides: Partial<FrameMessages> | undefined;

  private connected = false;
  private teardownShortcut: (() => void) | null = null;
  private teardownDialogKeys: (() => void) | null = null;
  private previousFocus: Element | null = null;

  private triggerButtonEl: HTMLButtonElement | null = null;
  private previewEl: HTMLElement | null = null;
  private noteCharCountEl: HTMLElement | null = null;
  private noteRedactionCountEl: HTMLElement | null = null;
  private noteSanitizedPreviewEl: HTMLElement | null = null;
  private submitButtonEl: HTMLButtonElement | null = null;

  constructor() {
    super();
    this.shadow = this.attachShadow({ mode: "open" });
    this.controller = new FrameController({
      locale: this.localeState,
      allow_sanitized_note: this.allowNoteState,
    });
    this.render();
  }

  get reporter(): FrameReporterLike | null {
    return this.reporterRef;
  }

  set reporter(value: FrameReporterLike | null) {
    this.reporterRef = value;
    this.controller.setReporter(value);
    this.render();
    if (this.controller.getState() === "open") {
      void this.refreshPreview();
    }
  }

  get categories(): readonly FrameCategoryOption[] {
    return this.controller.getCategories();
  }

  set categories(value: readonly FrameCategoryOption[]) {
    this.controller.setCategories(value);
    this.render();
    if (this.controller.getState() === "open") {
      void this.refreshPreview();
    }
  }

  get locale(): FrameLocale {
    return this.localeState;
  }

  set locale(value: FrameLocale) {
    const normalized: FrameLocale = value === "en" ? "en" : "es";
    this.localeState = normalized;
    this.controller.setLocale(normalized);
    if (this.getAttribute("locale") !== normalized) {
      this.setAttribute("locale", normalized);
    }
    this.render();
  }

  get messages(): Partial<FrameMessages> | undefined {
    return this.messageOverrides;
  }

  set messages(value: Partial<FrameMessages> | undefined) {
    this.messageOverrides = value;
    this.controller.setMessages(value);
    this.render();
  }

  get showTrigger(): boolean {
    return this.showTriggerState;
  }

  set showTrigger(value: boolean) {
    this.showTriggerState = Boolean(value);
    this.setAttribute("show-trigger", this.showTriggerState ? "true" : "false");
    this.render();
  }

  get shortcut(): string {
    return this.shortcutState;
  }

  set shortcut(value: string) {
    this.shortcutState = value;
    this.setAttribute("shortcut", value);
    if (this.connected) {
      this.rebindShortcut();
    }
  }

  get allowSanitizedNote(): boolean {
    return this.allowNoteState;
  }

  set allowSanitizedNote(value: boolean) {
    this.allowNoteState = Boolean(value);
    this.controller.setAllowSanitizedNote(this.allowNoteState);
    if (this.allowNoteState) {
      this.setAttribute("allow-sanitized-note", "");
    } else {
      this.removeAttribute("allow-sanitized-note");
    }
    this.render();
  }

  connectedCallback(): void {
    this.connected = true;
    this.syncAttributesFromElement();
    this.rebindShortcut();
    this.render();
    if (this.controller.getState() !== "closed") {
      this.bindDialogKeys();
    }
  }

  disconnectedCallback(): void {
    this.connected = false;
    this.unbindShortcut();
    this.unbindDialogKeys();
  }

  attributeChangedCallback(name: string, _oldValue: string | null, newValue: string | null): void {
    if (name === "locale") {
      this.localeState = newValue === "en" ? "en" : "es";
      this.controller.setLocale(this.localeState);
    } else if (name === "show-trigger") {
      this.showTriggerState = parseBooleanShowTrigger(newValue);
    } else if (name === "shortcut") {
      this.shortcutState = newValue ?? DEFAULT_SHORTCUT;
      if (this.connected) {
        this.rebindShortcut();
      }
    } else if (name === "allow-sanitized-note") {
      this.allowNoteState = parseBooleanAllowNote(newValue);
      this.controller.setAllowSanitizedNote(this.allowNoteState);
    }
    this.render();
  }

  open(defaultCategory?: SemanticKey): void {
    const doc = this.getOwnerDocument();
    if (this.controller.getState() === "closed") {
      this.previousFocus = getDeepActiveElement(doc);
    }

    this.controller.open(defaultCategory);
    this.bindDialogKeys();
    this.render();
    this.focusFirstDialogControl();

    const snapshot = this.controller.getSnapshot();
    this.dispatchComposedEvent<FrameOpenEventDetail>("ra:open", {
      category: snapshot.selected_category,
    });

    void this.refreshPreview();
  }

  close(): void {
    if (this.controller.getState() === "closed") {
      return;
    }

    const focusTarget = this.previousFocus;
    this.previousFocus = null;

    this.controller.close();
    this.unbindDialogKeys();
    this.render();

    if (focusTarget !== null) {
      focusElement(focusTarget);
    } else if (this.triggerButtonEl !== null) {
      focusElement(this.triggerButtonEl);
    }

    this.dispatchComposedEvent("ra:close", {});
  }

  toggle(defaultCategory?: SemanticKey): void {
    if (this.controller.getState() === "closed") {
      this.open(defaultCategory);
    } else {
      this.close();
    }
  }

  async refreshPreview(): Promise<FramePreviewSnapshot | null> {
    const snapshot = await this.controller.refreshPreview();
    if (this.previewEl) {
      this.previewEl.textContent = snapshot
        ? snapshot.json
        : this.controller.getMessages().previewEmpty;
    }
    return snapshot;
  }

  async submit(): Promise<FrameSubmissionSummary | null> {
    if (this.submitButtonEl) {
      this.submitButtonEl.disabled = true;
      this.submitButtonEl.textContent = this.controller.getMessages().submittingLabel;
    }

    const summary = await this.controller.submit();
    this.render();

    if (summary) {
      this.dispatchComposedEvent<FrameSubmissionSummary>("ra:submitted", summary);
      return summary;
    }

    const current = this.controller.getSnapshot();
    if (current.state === "queued" && current.queued) {
      this.dispatchComposedEvent<FrameQueuedEventDetail>("ra:queued", current.queued);
      return null;
    }
    if (current.state === "error") {
      this.dispatchComposedEvent<FrameErrorEventDetail>("ra:error", {
        message: current.error_message ?? current.messages.errorSubmissionFailed,
      });
    }
    return null;
  }

  private getOwnerDocument(): Document | undefined {
    const candidate = this.ownerDocument ?? globalThis.document;
    return candidate ?? undefined;
  }

  private syncAttributesFromElement(): void {
    const localeAttr = this.getAttribute("locale");
    if (localeAttr !== null) {
      this.localeState = localeAttr === "en" ? "en" : "es";
      this.controller.setLocale(this.localeState);
    }

    if (this.hasAttribute("show-trigger")) {
      this.showTriggerState = parseBooleanShowTrigger(this.getAttribute("show-trigger"));
    }

    const shortcutAttr = this.getAttribute("shortcut");
    if (shortcutAttr !== null) {
      this.shortcutState = shortcutAttr;
    }

    if (this.hasAttribute("allow-sanitized-note")) {
      this.allowNoteState = parseBooleanAllowNote(this.getAttribute("allow-sanitized-note"));
      this.controller.setAllowSanitizedNote(this.allowNoteState);
    }
  }

  private rebindShortcut(): void {
    this.unbindShortcut();
    const doc = this.getOwnerDocument();
    const winTarget =
      typeof globalThis.window !== "undefined"
        ? (globalThis.window as unknown as KeyboardEventTargetLike)
        : (doc as unknown as KeyboardEventTargetLike | undefined);

    if (!winTarget) {
      return;
    }

    this.teardownShortcut = bindGlobalShortcut({
      shortcut: this.shortcutState,
      target: winTarget,
      ...(doc ? { document: doc as unknown as DocumentActiveElementLike } : {}),
      onTrigger: () => {
        this.toggle();
      },
    });
  }

  private unbindShortcut(): void {
    if (this.teardownShortcut) {
      this.teardownShortcut();
      this.teardownShortcut = null;
    }
  }

  private bindDialogKeys(): void {
    if (this.teardownDialogKeys) {
      return;
    }
    const target = this.getOwnerDocument() as unknown as KeyboardEventTargetLike | undefined;
    if (!target) {
      return;
    }

    const listener = (event: KeyboardEventLike): void => {
      if (this.controller.getState() === "closed") {
        return;
      }

      if (event.key === "Escape") {
        event.preventDefault?.();
        this.close();
        return;
      }

      if (event.key === "Tab") {
        this.handleFocusTrap(event);
      }
    };

    target.addEventListener("keydown", listener);
    this.teardownDialogKeys = () => {
      target.removeEventListener("keydown", listener);
    };
  }

  private unbindDialogKeys(): void {
    if (this.teardownDialogKeys) {
      this.teardownDialogKeys();
      this.teardownDialogKeys = null;
    }
  }

  private getDialogFocusables(): HTMLElement[] {
    const dialog = this.shadow.querySelector('[part="dialog"]');
    if (!dialog) {
      return [];
    }
    return Array.from(dialog.querySelectorAll(FOCUSABLE_SELECTOR)) as HTMLElement[];
  }

  private focusFirstDialogControl(): void {
    const focusables = this.getDialogFocusables();
    const first = focusables[0];
    if (first) {
      focusElement(first);
      return;
    }
    const dialog = this.shadow.querySelector('[part="dialog"]');
    if (dialog) {
      focusElement(dialog);
    }
  }

  private handleFocusTrap(event: KeyboardEventLike): void {
    const focusables = this.getDialogFocusables();
    if (focusables.length === 0) {
      event.preventDefault?.();
      return;
    }

    const first = focusables[0]!;
    const last = focusables[focusables.length - 1]!;
    const active = this.shadow.activeElement;
    const currentIndex = focusables.indexOf(active as HTMLElement);

    if (event.shiftKey) {
      if (currentIndex <= 0) {
        event.preventDefault?.();
        focusElement(last);
      }
    } else if (currentIndex === -1 || currentIndex >= focusables.length - 1) {
      event.preventDefault?.();
      focusElement(first);
    }
  }

  private dispatchComposedEvent<T>(name: string, detail: T): void {
    const EventCtor = globalThis.CustomEvent;
    if (typeof EventCtor !== "function") {
      return;
    }
    this.dispatchEvent(
      new EventCtor(name, {
        bubbles: true,
        composed: true,
        detail,
      }),
    );
  }

  private clearShadow(): void {
    while (this.shadow.firstChild) {
      this.shadow.removeChild(this.shadow.firstChild);
    }
    this.triggerButtonEl = null;
    this.previewEl = null;
    this.noteCharCountEl = null;
    this.noteRedactionCountEl = null;
    this.noteSanitizedPreviewEl = null;
    this.submitButtonEl = null;
  }

  private createEl<K extends keyof HTMLElementTagNameMap>(
    doc: Document,
    tag: K,
    attrs?: Readonly<Record<string, string>>,
    text?: string,
  ): HTMLElementTagNameMap[K] {
    const el = doc.createElement(tag);
    if (attrs) {
      for (const [k, v] of Object.entries(attrs)) {
        el.setAttribute(k, v);
      }
    }
    if (text !== undefined) {
      el.textContent = text;
    }
    return el;
  }

  private updateNoteDisplays(): void {
    const note = this.controller.getSnapshot().note;
    const messages = this.controller.getMessages();

    if (this.noteCharCountEl) {
      this.noteCharCountEl.textContent = `${messages.noteCharCountLabel}: ${note.raw_length}/${note.max_length}`;
    }
    if (this.noteRedactionCountEl) {
      this.noteRedactionCountEl.textContent = `${messages.noteRedactionsLabel}: ${note.redaction_count}`;
    }
    if (this.noteSanitizedPreviewEl) {
      this.noteSanitizedPreviewEl.textContent = `${messages.noteSanitizedPreviewLabel}: ${note.sanitized_preview}`;
    }
  }

  private renderTicketRef(doc: Document, ticketRef: TicketRef): HTMLElement {
    const wrapper = this.createEl(doc, "div", { class: "ra-status-detail" });
    const messages = this.controller.getMessages();
    const idLine = this.createEl(
      doc,
      "div",
      undefined,
      `${messages.ticketRefLabel}: ${ticketRef.id}`,
    );
    wrapper.appendChild(idLine);

    if (isSafeTicketUrl(ticketRef.url)) {
      const link = this.createEl(
        doc,
        "a",
        {
          class: "ra-ticket-link",
          href: ticketRef.url!,
          target: "_blank",
          rel: "noopener noreferrer",
        },
        messages.ticketLinkLabel,
      );
      wrapper.appendChild(link);
    }

    return wrapper;
  }

  private render(): void {
    const doc = this.getOwnerDocument();
    if (!doc) {
      return;
    }

    const snapshot = this.controller.getSnapshot();
    const { messages } = snapshot;

    this.clearShadow();

    const styleEl = this.createEl(doc, "style");
    styleEl.textContent = FRAME_STYLES;
    this.shadow.appendChild(styleEl);

    if (this.showTriggerState) {
      const triggerBtn = this.createEl(doc, "button", {
        type: "button",
        part: "trigger",
        "aria-label": messages.triggerAriaLabel,
        "aria-haspopup": "dialog",
        "aria-expanded": snapshot.state === "closed" ? "false" : "true",
      });
      const triggerSlot = this.createEl(doc, "slot", { name: "trigger" });
      const fallbackText = this.createEl(doc, "span", undefined, messages.triggerLabel);
      triggerSlot.appendChild(fallbackText);
      triggerBtn.appendChild(triggerSlot);
      triggerBtn.addEventListener("click", () => {
        this.toggle();
      });
      this.shadow.appendChild(triggerBtn);
      this.triggerButtonEl = triggerBtn;
    }

    if (snapshot.state === "closed") {
      return;
    }

    const backdrop = this.createEl(doc, "div", { part: "backdrop" });
    backdrop.addEventListener("click", (event) => {
      if (event.target === backdrop) {
        this.close();
      }
    });

    const dialog = this.createEl(doc, "div", {
      part: "dialog",
      role: "dialog",
      "aria-modal": "true",
      "aria-labelledby": DIALOG_TITLE_ID,
      tabindex: "-1",
    });

    // Header
    const header = this.createEl(doc, "header", { part: "header" });
    const titleWrap = this.createEl(doc, "div", { id: DIALOG_TITLE_ID });
    const headerSlot = this.createEl(doc, "slot", { name: "header" });
    const titleEl = this.createEl(doc, "h2", { class: "ra-title" }, messages.dialogTitle);
    headerSlot.appendChild(titleEl);
    titleWrap.appendChild(headerSlot);

    const closeBtn = this.createEl(
      doc,
      "button",
      {
        type: "button",
        class: "ra-close-btn",
        "aria-label": messages.closeLabel,
      },
      messages.closeLabel,
    );
    closeBtn.addEventListener("click", () => {
      this.close();
    });

    header.appendChild(titleWrap);
    header.appendChild(closeBtn);
    dialog.appendChild(header);

    // Body
    const body = this.createEl(doc, "div", { part: "body" });

    const noticeWrap = this.createEl(doc, "div", { class: "ra-notice" });
    const noticeSlot = this.createEl(doc, "slot", { name: "notice" });
    const noticeText = this.createEl(doc, "span", undefined, messages.privacyNoticeKeyOnly);
    noticeSlot.appendChild(noticeText);
    noticeWrap.appendChild(noticeSlot);
    body.appendChild(noticeWrap);

    if (snapshot.state === "submitted" && snapshot.submission) {
      const box = this.createEl(doc, "div", { class: "ra-status-success", role: "status" });
      box.appendChild(this.createEl(doc, "p", { class: "ra-status-title" }, messages.submittedTitle));
      box.appendChild(
        this.createEl(
          doc,
          "p",
          { class: "ra-status-detail" },
          `${messages.reportIdLabel}: ${snapshot.submission.report_id}`,
        ),
      );
      if (snapshot.submission.ticket_ref) {
        box.appendChild(this.renderTicketRef(doc, snapshot.submission.ticket_ref));
      }
      body.appendChild(box);
    } else if (snapshot.state === "queued" && snapshot.queued) {
      const box = this.createEl(doc, "div", { class: "ra-status-queued", role: "status" });
      box.appendChild(this.createEl(doc, "p", { class: "ra-status-title" }, messages.queuedTitle));
      box.appendChild(
        this.createEl(
          doc,
          "p",
          { class: "ra-status-detail" },
          `${messages.reportIdLabel}: ${snapshot.queued.report_id}`,
        ),
      );
      if (snapshot.queued.error_message) {
        box.appendChild(
          this.createEl(doc, "p", { class: "ra-status-detail" }, snapshot.queued.error_message),
        );
      }
      body.appendChild(box);
    } else {
      if (snapshot.state === "error" && snapshot.error_message) {
        const errBox = this.createEl(doc, "div", { class: "ra-status-error", role: "alert" });
        errBox.appendChild(this.createEl(doc, "p", { class: "ra-status-title" }, messages.errorTitle));
        errBox.appendChild(this.createEl(doc, "p", { class: "ra-status-detail" }, snapshot.error_message));
        body.appendChild(errBox);
      }

      // Closed semantic category selector (never free-text input).
      const categoryField = this.createEl(doc, "div", { class: "ra-field" });
      const categoryLabel = this.createEl(
        doc,
        "label",
        { class: "ra-label", for: CATEGORY_SELECT_ID },
        messages.categoryLabel,
      );
      const select = this.createEl(doc, "select", {
        id: CATEGORY_SELECT_ID,
        class: "ra-select",
        "data-ra-category-select": "true",
      });
      if (snapshot.categories.length === 0) {
        const placeholder = this.createEl(
          doc,
          "option",
          { value: "" },
          messages.categoryPlaceholder,
        );
        select.appendChild(placeholder);
        select.disabled = true;
      } else {
        for (const cat of snapshot.categories) {
          const opt = this.createEl(doc, "option", { value: cat.key }, cat.label);
          if (cat.key === snapshot.selected_category) {
            opt.selected = true;
            opt.setAttribute("selected", "selected");
          }
          select.appendChild(opt);
        }
      }
      select.addEventListener("change", () => {
        if (this.controller.selectCategory(select.value)) {
          void this.refreshPreview();
        }
      });

      categoryField.appendChild(categoryLabel);
      categoryField.appendChild(select);
      body.appendChild(categoryField);

      // Sanitized note rendered ONLY under explicit double opt-in.
      if (snapshot.note.enabled) {
        const noteField = this.createEl(doc, "div", { class: "ra-field" });
        const noteLabel = this.createEl(
          doc,
          "label",
          { class: "ra-label", for: NOTE_INPUT_ID },
          messages.noteLabel,
        );
        const warning = this.createEl(
          doc,
          "p",
          {
            id: NOTE_WARNING_ID,
            class: "ra-note-warning",
            role: "alert",
          },
          messages.noteAntiPiiWarning,
        );
        const textarea = this.createEl(doc, "textarea", {
          id: NOTE_INPUT_ID,
          class: "ra-note-input",
          maxlength: String(MAX_SANITIZED_NOTE_LENGTH),
          placeholder: messages.notePlaceholder,
          "aria-describedby": NOTE_WARNING_ID,
        });
        const metaRow = this.createEl(doc, "div", {
          class: "ra-note-meta",
          "aria-live": "polite",
        });
        const charCount = this.createEl(doc, "span", { "data-ra-char-count": "true" });
        const redactionCount = this.createEl(doc, "span", { "data-ra-redaction-count": "true" });
        const sanitizedPreview = this.createEl(doc, "p", {
          class: "ra-note-sanitized",
          "data-ra-note-preview": "true",
        });

        this.noteCharCountEl = charCount;
        this.noteRedactionCountEl = redactionCount;
        this.noteSanitizedPreviewEl = sanitizedPreview;
        this.updateNoteDisplays();

        textarea.addEventListener("input", () => {
          const currentValue = (textarea as HTMLTextAreaElement).value;
          try {
            this.controller.setUserNote(currentValue);
            this.updateNoteDisplays();
            void this.refreshPreview();
          } catch {
            if (this.noteRedactionCountEl) {
              this.noteRedactionCountEl.textContent = `${messages.noteRedactionsLabel}: 0`;
            }
            if (this.noteSanitizedPreviewEl) {
              this.noteSanitizedPreviewEl.textContent = messages.errorSubmissionFailed;
            }
          }
        });

        metaRow.appendChild(charCount);
        metaRow.appendChild(redactionCount);
        noteField.appendChild(noteLabel);
        noteField.appendChild(warning);
        noteField.appendChild(textarea);
        noteField.appendChild(metaRow);
        noteField.appendChild(sanitizedPreview);
        body.appendChild(noteField);
      }
    }

    // Read-only sanitized JSON preview
    const previewField = this.createEl(doc, "div", { class: "ra-field" });
    const previewLabel = this.createEl(doc, "span", { class: "ra-label" }, messages.previewLabel);
    const previewPre = this.createEl(
      doc,
      "pre",
      {
        part: "preview",
        "aria-label": messages.previewLabel,
        tabindex: "0",
      },
      snapshot.preview ? snapshot.preview.json : messages.previewEmpty,
    );
    this.previewEl = previewPre;
    previewField.appendChild(previewLabel);
    previewField.appendChild(previewPre);
    body.appendChild(previewField);
    dialog.appendChild(body);

    // Footer
    const footer = this.createEl(doc, "footer", { part: "footer" });
    const footerSlot = this.createEl(doc, "slot", { name: "footer" });
    footer.appendChild(footerSlot);

    const isTerminalState = snapshot.state === "submitted" || snapshot.state === "queued";
    const cancelBtn = this.createEl(
      doc,
      "button",
      {
        type: "button",
        part: "cancel-button",
      },
      isTerminalState ? messages.doneLabel : messages.cancelLabel,
    );
    cancelBtn.addEventListener("click", () => {
      this.close();
    });
    footer.appendChild(cancelBtn);

    if (!isTerminalState) {
      const submitBtn = this.createEl(
        doc,
        "button",
        {
          type: "button",
          part: "submit-button",
        },
        snapshot.state === "submitting"
          ? messages.submittingLabel
          : snapshot.state === "error"
            ? messages.retryLabel
            : messages.submitLabel,
      );
      if (snapshot.state === "submitting") {
        submitBtn.disabled = true;
      }
      submitBtn.addEventListener("click", () => {
        void this.submit();
      });
      footer.appendChild(submitBtn);
      this.submitButtonEl = submitBtn;
    }

    dialog.appendChild(footer);
    backdrop.appendChild(dialog);
    this.shadow.appendChild(backdrop);
  }
}

export function defineReportAnyFrame(
  tagName = DEFAULT_FRAME_TAG,
  registry: CustomElementRegistry | undefined = globalThis.customElements,
): boolean {
  if (!registry) {
    return false;
  }
  if (registry.get(tagName) !== undefined) {
    return false;
  }
  registry.define(tagName, ReportAnyFrameElement);
  return true;
}
