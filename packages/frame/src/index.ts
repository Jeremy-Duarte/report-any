import type {
  FrameCategoryOption,
  FrameReporterLike,
} from "./controller.js";
import type { ReportAnyFrameElement } from "./element.js";
import type { FrameLocale, FrameMessages } from "./i18n.js";

export {
  FrameController,
  MAX_SANITIZED_NOTE_LENGTH,
  type FrameCategoryOption,
  type FrameControllerConfig,
  type FrameNoteState,
  type FramePreviewSnapshot,
  type FrameQueuedSummary,
  type FrameReporterLike,
  type FrameSnapshot,
  type FrameState,
  type FrameSubmissionSummary,
} from "./controller.js";
export {
  DEFAULT_FRAME_TAG,
  ReportAnyFrameElement,
  defineReportAnyFrame,
  isSafeTicketUrl,
  type FrameErrorEventDetail,
  type FrameOpenEventDetail,
  type FrameQueuedEventDetail,
} from "./element.js";
export {
  FRAME_MESSAGES,
  resolveMessages,
  type FrameLocale,
  type FrameMessages,
} from "./i18n.js";
export {
  FRAME_CSS_TOKENS,
  FRAME_PARTS,
  FRAME_SLOTS,
  FRAME_STYLES,
  type FramePart,
  type FrameSlot,
} from "./styles.js";
export {
  DEFAULT_SHORTCUT,
  bindGlobalShortcut,
  detectShortcutPlatform,
  isTargetIgnored,
  matchesShortcut,
  parseShortcut,
  type BindGlobalShortcutOptions,
  type DocumentActiveElementLike,
  type KeyboardEventLike,
  type KeyboardEventTargetLike,
  type ParsedShortcut,
  type ShortcutPlatform,
} from "./triggers.js";

export interface ReportAnyFrameAttributes {
  locale?: FrameLocale;
  "show-trigger"?: "true" | "false" | boolean;
  shortcut?: string;
  "allow-sanitized-note"?: "" | "true" | "false" | boolean;
}

export interface ReportAnyFrameJSXProps extends ReportAnyFrameAttributes {
  id?: string;
  class?: string;
  className?: string;
  slot?: string;
  part?: string;
  title?: string;
  style?: unknown;
  hidden?: boolean;
  tabIndex?: number;
  key?: string | number | null;
  ref?: unknown;
  children?: unknown;
  reporter?: FrameReporterLike | null;
  categories?: readonly FrameCategoryOption[];
  messages?: Partial<FrameMessages>;
  showTrigger?: boolean;
  allowSanitizedNote?: boolean;
  [dataAttr: `data-${string}`]: unknown;
  [ariaAttr: `aria-${string}`]: unknown;
}

declare global {
  interface HTMLElementTagNameMap {
    "report-any-frame": ReportAnyFrameElement;
  }

  namespace JSX {
    interface IntrinsicElements {
      "report-any-frame": ReportAnyFrameJSXProps;
    }
  }

  namespace React {
    namespace JSX {
      interface IntrinsicElements {
        "report-any-frame": ReportAnyFrameJSXProps;
      }
    }
  }
}
