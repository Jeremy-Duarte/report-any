import {
  SEMANTIC_KEY_RE,
  ScrubberFailureError,
  serializeReport,
  type BuildReportInput,
  type NamingConvention,
  type PrivacyMode,
  type ReportSubmissionResult,
  type ReportV1,
  type ScrubResult,
  type SemanticKey,
  type SerializationOptions,
  type TicketRef,
} from "@report-any/core";
import { resolveMessages, type FrameLocale, type FrameMessages } from "./i18n.js";

export const MAX_SANITIZED_NOTE_LENGTH = 500;

export type FrameState = "closed" | "open" | "submitting" | "submitted" | "queued" | "error";

export interface FrameCategoryOption {
  readonly key: SemanticKey;
  readonly label: string;
}

export interface FrameSubmissionSummary {
  readonly report_id: string;
  readonly ticket_ref?: TicketRef;
}

export interface FrameQueuedSummary {
  readonly report_id: string;
  readonly ok: false;
  readonly queued: true;
  readonly retryable: boolean;
  readonly error_message?: string;
}

export interface FrameNoteState {
  readonly enabled: boolean;
  readonly raw_length: number;
  readonly max_length: number;
  readonly sanitized_preview: string;
  readonly redaction_count: number;
  readonly redacted_rules: readonly string[];
}

export interface FramePreviewSnapshot {
  readonly report: ReportV1;
  readonly serialized: Record<string, unknown>;
  readonly json: string;
  readonly naming_convention: NamingConvention;
}

export interface FrameSnapshot {
  readonly state: FrameState;
  readonly categories: readonly FrameCategoryOption[];
  readonly selected_category: SemanticKey | null;
  readonly note: FrameNoteState;
  readonly preview: FramePreviewSnapshot | null;
  readonly submission: FrameSubmissionSummary | null;
  readonly queued: FrameQueuedSummary | null;
  readonly error_message: string | null;
  readonly locale: FrameLocale;
  readonly messages: FrameMessages;
}

export interface FrameReporterLike {
  getPrivacyMode(): PrivacyMode;
  getSerializationOptions(): SerializationOptions;
  scrubNotePreview(text: string): ScrubResult<string>;
  buildReport(input: BuildReportInput): Promise<ReportV1>;
  previewReport?(input: BuildReportInput): Promise<ReportV1>;
  submitReport(input: BuildReportInput): Promise<ReportSubmissionResult>;
}

export interface FrameControllerConfig {
  reporter?: FrameReporterLike | null;
  categories?: readonly FrameCategoryOption[];
  allow_sanitized_note?: boolean;
  locale?: FrameLocale;
  messages?: Partial<FrameMessages>;
}

type FrameListener = (snapshot: FrameSnapshot) => void;

function normalizeCategories(
  categories: readonly FrameCategoryOption[] | undefined,
): FrameCategoryOption[] {
  if (!categories || categories.length === 0) {
    return [];
  }

  const seen = new Set<string>();
  const out: FrameCategoryOption[] = [];

  for (const item of categories) {
    if (!SEMANTIC_KEY_RE.test(item.key)) {
      throw new Error(`Invalid Frame category SemanticKey: "${item.key}"`);
    }
    if (seen.has(item.key)) {
      continue;
    }
    seen.add(item.key);
    out.push({ key: item.key, label: item.label });
  }

  return out;
}

export class FrameController {
  private reporter: FrameReporterLike | null;
  private categories: FrameCategoryOption[];
  private allowSanitizedNote: boolean;
  private locale: FrameLocale;
  private messageOverrides: Partial<FrameMessages> | undefined;
  private messages: FrameMessages;

  private state: FrameState = "closed";
  private selectedCategory: SemanticKey | null = null;
  private rawNote = "";
  private sanitizedPreview = "";
  private redactionCount = 0;
  private redactedRules: string[] = [];
  private preview: FramePreviewSnapshot | null = null;
  private submission: FrameSubmissionSummary | null = null;
  private queued: FrameQueuedSummary | null = null;
  private errorMessage: string | null = null;
  private previewGeneration = 0;

  private readonly listeners = new Set<FrameListener>();

  constructor(config: FrameControllerConfig = {}) {
    this.reporter = config.reporter ?? null;
    this.categories = normalizeCategories(config.categories);
    this.allowSanitizedNote = config.allow_sanitized_note === true;
    this.locale = config.locale === "en" ? "en" : "es";
    this.messageOverrides = config.messages;
    this.messages = resolveMessages(this.locale, this.messageOverrides);
  }

  isNoteEnabled(): boolean {
    return (
      this.allowSanitizedNote === true &&
      this.reporter !== null &&
      this.reporter.getPrivacyMode() === "key-only-sanitized-note"
    );
  }

  getState(): FrameState {
    return this.state;
  }

  getLocale(): FrameLocale {
    return this.locale;
  }

  getMessages(): FrameMessages {
    return { ...this.messages };
  }

  getCategories(): readonly FrameCategoryOption[] {
    return this.categories.map((c) => ({ ...c }));
  }

  setReporter(reporter: FrameReporterLike | null): void {
    this.reporter = reporter;
    this.previewGeneration += 1;
    this.preview = null;
    if (!this.isNoteEnabled()) {
      this.clearNoteState();
    } else if (this.rawNote.length > 0) {
      this.applyNoteScrub(this.rawNote);
    }
    this.notify();
  }

  setCategories(categories: readonly FrameCategoryOption[]): void {
    this.categories = normalizeCategories(categories);
    if (this.selectedCategory !== null && !this.hasCategory(this.selectedCategory)) {
      this.selectedCategory = this.categories[0]?.key ?? null;
    }
    this.notify();
  }

  setAllowSanitizedNote(allowed: boolean): void {
    this.allowSanitizedNote = allowed === true;
    if (!this.isNoteEnabled()) {
      this.clearNoteState();
    }
    this.notify();
  }

  setLocale(locale: FrameLocale): void {
    this.locale = locale === "en" ? "en" : "es";
    this.messages = resolveMessages(this.locale, this.messageOverrides);
    this.notify();
  }

  setMessages(overrides: Partial<FrameMessages> | undefined): void {
    this.messageOverrides = overrides;
    this.messages = resolveMessages(this.locale, this.messageOverrides);
    this.notify();
  }

  open(defaultCategory?: SemanticKey): void {
    this.state = "open";
    this.submission = null;
    this.queued = null;
    this.errorMessage = null;

    if (defaultCategory !== undefined && this.hasCategory(defaultCategory)) {
      this.selectedCategory = defaultCategory;
    } else if (this.selectedCategory === null || !this.hasCategory(this.selectedCategory)) {
      this.selectedCategory = this.categories[0]?.key ?? null;
    }

    if (!this.isNoteEnabled()) {
      this.clearNoteState();
    }

    this.notify();
  }

  close(): void {
    this.state = "closed";
    this.previewGeneration += 1;
    this.clearNoteState();
    this.preview = null;
    this.submission = null;
    this.queued = null;
    this.errorMessage = null;
    this.notify();
  }

  toggle(defaultCategory?: SemanticKey): void {
    if (this.state === "closed") {
      this.open(defaultCategory);
    } else {
      this.close();
    }
  }

  resetToOpen(): void {
    this.state = "open";
    this.submission = null;
    this.queued = null;
    this.errorMessage = null;
    this.notify();
  }

  selectCategory(key: SemanticKey): boolean {
    if (!this.hasCategory(key)) {
      return false;
    }
    this.selectedCategory = key;
    this.errorMessage = null;
    this.notify();
    return true;
  }

  setUserNote(text: string): FrameNoteState {
    if (!this.isNoteEnabled() || this.reporter === null) {
      this.clearNoteState();
      this.notify();
      return this.getNoteState();
    }

    const clamped = text.slice(0, MAX_SANITIZED_NOTE_LENGTH);
    this.rawNote = clamped;
    this.applyNoteScrub(clamped);
    this.notify();
    return this.getNoteState();
  }

  async refreshPreview(): Promise<FramePreviewSnapshot | null> {
    if (
      this.reporter === null ||
      this.selectedCategory === null ||
      !this.hasCategory(this.selectedCategory)
    ) {
      this.preview = null;
      this.notify();
      return null;
    }

    const generation = ++this.previewGeneration;
    const input = this.buildInput(this.selectedCategory);
    const reporter = this.reporter;

    try {
      const report =
        typeof reporter.previewReport === "function"
          ? await reporter.previewReport(input)
          : await reporter.buildReport(input);

      if (generation !== this.previewGeneration || this.state === "closed") {
        return null;
      }

      const snapshot = this.createPreviewSnapshot(report, reporter.getSerializationOptions());
      this.preview = snapshot;
      this.notify();
      return snapshot;
    } catch {
      if (generation === this.previewGeneration) {
        this.preview = null;
        this.notify();
      }
      return null;
    }
  }

  async submit(): Promise<FrameSubmissionSummary | null> {
    if (this.state === "submitting") {
      return null;
    }

    if (this.reporter === null) {
      this.state = "error";
      this.errorMessage = this.messages.errorNoReporter;
      this.notify();
      return null;
    }

    if (this.selectedCategory === null || !this.hasCategory(this.selectedCategory)) {
      this.state = "error";
      this.errorMessage = this.messages.errorInvalidCategory;
      this.notify();
      return null;
    }

    this.state = "submitting";
    this.errorMessage = null;
    this.submission = null;
    this.queued = null;
    this.notify();

    const reporter = this.reporter;
    const input = this.buildInput(this.selectedCategory);

    try {
      const result = await reporter.submitReport(input);
      if (result.ok === true) {
        const ticketRef = result.report.ticket_ref ?? result.ticket_ref;
        const summary: FrameSubmissionSummary = {
          report_id: result.report.report_id,
          ...(ticketRef !== undefined ? { ticket_ref: ticketRef } : {}),
        };
        this.submission = summary;
        this.queued = null;
        this.previewGeneration += 1;
        this.preview = this.createPreviewSnapshot(result.report, reporter.getSerializationOptions());
        this.clearNoteState();
        this.state = "submitted";
        this.notify();
        return summary;
      }

      if (result.queued === true) {
        const safeErr = this.sanitizeOptionalErrorMessage(reporter, result.error_message);
        const queuedSummary: FrameQueuedSummary = {
          report_id: result.report.report_id,
          ok: false,
          queued: true,
          retryable: Boolean(result.retryable),
          ...(safeErr !== undefined ? { error_message: safeErr } : {}),
        };
        this.submission = null;
        this.queued = queuedSummary;
        this.errorMessage = safeErr ?? null;
        this.previewGeneration += 1;
        this.preview = this.createPreviewSnapshot(result.report, reporter.getSerializationOptions());
        this.clearNoteState();
        this.state = "queued";
        this.notify();
        return null;
      }

      this.submission = null;
      this.queued = null;
      this.state = "error";
      this.errorMessage = this.sanitizeErrorMessage(reporter, result.error_message);
      this.notify();
      return null;
    } catch (err) {
      this.state = "error";
      if (err instanceof ScrubberFailureError) {
        this.errorMessage = this.messages.errorSubmissionFailed;
      } else {
        this.errorMessage = this.messages.errorSubmissionFailed;
      }
      this.notify();
      return null;
    }
  }

  getSnapshot(): FrameSnapshot {
    return {
      state: this.state,
      categories: this.categories.map((c) => ({ ...c })),
      selected_category: this.selectedCategory,
      note: this.getNoteState(),
      preview: this.preview,
      submission: this.submission ? { ...this.submission } : null,
      queued: this.queued ? { ...this.queued } : null,
      error_message: this.errorMessage,
      locale: this.locale,
      messages: { ...this.messages },
    };
  }

  subscribe(listener: FrameListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private hasCategory(key: SemanticKey): boolean {
    return this.categories.some((c) => c.key === key);
  }

  private clearNoteState(): void {
    this.rawNote = "";
    this.sanitizedPreview = "";
    this.redactionCount = 0;
    this.redactedRules = [];
  }

  private applyNoteScrub(clamped: string): void {
    if (clamped.length === 0 || this.reporter === null) {
      this.sanitizedPreview = "";
      this.redactionCount = 0;
      this.redactedRules = [];
      return;
    }

    try {
      const scrubbed = this.reporter.scrubNotePreview(clamped);
      this.sanitizedPreview = scrubbed.value;
      this.redactionCount = scrubbed.redaction_count;
      this.redactedRules = [...scrubbed.redacted_rules];
    } catch {
      // Fail-closed: never display unscrubbed note content if scrubber fails.
      this.sanitizedPreview = "";
      this.redactionCount = 0;
      this.redactedRules = [];
      throw new ScrubberFailureError("note-preview", "failed to sanitize note preview");
    }
  }

  private getNoteState(): FrameNoteState {
    return {
      enabled: this.isNoteEnabled(),
      raw_length: this.rawNote.length,
      max_length: MAX_SANITIZED_NOTE_LENGTH,
      sanitized_preview: this.sanitizedPreview,
      redaction_count: this.redactionCount,
      redacted_rules: [...this.redactedRules],
    };
  }

  private buildInput(category: SemanticKey): BuildReportInput {
    const clampedNote = this.rawNote.slice(0, MAX_SANITIZED_NOTE_LENGTH);
    const includeNote = this.isNoteEnabled() && clampedNote.trim().length > 0;
    return {
      category,
      ...(includeNote ? { user_note: clampedNote } : {}),
    };
  }

  private createPreviewSnapshot(
    report: ReportV1,
    serialization: SerializationOptions,
  ): FramePreviewSnapshot {
    const naming: NamingConvention = serialization.naming_convention ?? "snake_case";
    const serialized = serializeReport(report, serialization);
    return {
      report,
      serialized,
      json: JSON.stringify(serialized, null, 2),
      naming_convention: naming,
    };
  }

  private sanitizeOptionalErrorMessage(
    reporter: FrameReporterLike,
    rawMessage: string | undefined,
  ): string | undefined {
    if (typeof rawMessage !== "string" || rawMessage.trim().length === 0) {
      return undefined;
    }

    try {
      const scrubbed = reporter.scrubNotePreview(rawMessage);
      const safe = scrubbed.value.trim().slice(0, 200);
      return safe.length > 0 ? safe : undefined;
    } catch {
      return undefined;
    }
  }

  private sanitizeErrorMessage(
    reporter: FrameReporterLike,
    rawMessage: string | undefined,
  ): string {
    return this.sanitizeOptionalErrorMessage(reporter, rawMessage) ?? this.messages.errorSubmissionFailed;
  }

  private notify(): void {
    const snapshot = this.getSnapshot();
    for (const listener of this.listeners) {
      listener(snapshot);
    }
  }
}
