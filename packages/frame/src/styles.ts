export const FRAME_CSS_TOKENS = {
  "--ra-z-index": "9999",
  "--ra-bg": "#ffffff",
  "--ra-surface": "#f4f6f8",
  "--ra-text": "#111827",
  "--ra-text-muted": "#4b5563",
  "--ra-border": "#d1d5db",
  "--ra-accent": "#2563eb",
  "--ra-accent-text": "#ffffff",
  "--ra-danger": "#dc2626",
  "--ra-warning": "#d97706",
  "--ra-success": "#16a34a",
  "--ra-radius": "12px",
  "--ra-shadow": "0 18px 40px rgba(0, 0, 0, 0.18)",
  "--ra-font-family": "system-ui, -apple-system, sans-serif",
  "--ra-mono-font": "ui-monospace, SFMono-Regular, monospace",
  "--ra-modal-width": "460px",
  "--ra-trigger-bottom": "20px",
  "--ra-trigger-right": "20px",
} as const;

export const FRAME_PARTS = [
  "trigger",
  "backdrop",
  "dialog",
  "header",
  "body",
  "preview",
  "footer",
  "submit-button",
  "cancel-button",
] as const;

export const FRAME_SLOTS = ["trigger", "header", "notice", "footer"] as const;

export type FramePart = (typeof FRAME_PARTS)[number];
export type FrameSlot = (typeof FRAME_SLOTS)[number];

export const FRAME_STYLES = `
:host {
  --_ra-z-index: var(--ra-z-index, ${FRAME_CSS_TOKENS["--ra-z-index"]});
  --_ra-bg: var(--ra-bg, ${FRAME_CSS_TOKENS["--ra-bg"]});
  --_ra-surface: var(--ra-surface, ${FRAME_CSS_TOKENS["--ra-surface"]});
  --_ra-text: var(--ra-text, ${FRAME_CSS_TOKENS["--ra-text"]});
  --_ra-text-muted: var(--ra-text-muted, ${FRAME_CSS_TOKENS["--ra-text-muted"]});
  --_ra-border: var(--ra-border, ${FRAME_CSS_TOKENS["--ra-border"]});
  --_ra-accent: var(--ra-accent, ${FRAME_CSS_TOKENS["--ra-accent"]});
  --_ra-accent-text: var(--ra-accent-text, ${FRAME_CSS_TOKENS["--ra-accent-text"]});
  --_ra-danger: var(--ra-danger, ${FRAME_CSS_TOKENS["--ra-danger"]});
  --_ra-warning: var(--ra-warning, ${FRAME_CSS_TOKENS["--ra-warning"]});
  --_ra-success: var(--ra-success, ${FRAME_CSS_TOKENS["--ra-success"]});
  --_ra-radius: var(--ra-radius, ${FRAME_CSS_TOKENS["--ra-radius"]});
  --_ra-shadow: var(--ra-shadow, ${FRAME_CSS_TOKENS["--ra-shadow"]});
  --_ra-font-family: var(--ra-font-family, ${FRAME_CSS_TOKENS["--ra-font-family"]});
  --_ra-mono-font: var(--ra-mono-font, ${FRAME_CSS_TOKENS["--ra-mono-font"]});
  --_ra-modal-width: var(--ra-modal-width, ${FRAME_CSS_TOKENS["--ra-modal-width"]});
  --_ra-trigger-bottom: var(--ra-trigger-bottom, ${FRAME_CSS_TOKENS["--ra-trigger-bottom"]});
  --_ra-trigger-right: var(--ra-trigger-right, ${FRAME_CSS_TOKENS["--ra-trigger-right"]});
  font-family: var(--_ra-font-family);
  color: var(--_ra-text);
  box-sizing: border-box;
}

*, *::before, *::after {
  box-sizing: border-box;
}

[part="trigger"] {
  position: fixed;
  bottom: var(--_ra-trigger-bottom);
  right: var(--_ra-trigger-right);
  z-index: var(--_ra-z-index);
  display: inline-flex;
  align-items: center;
  gap: 8px;
  padding: 10px 16px;
  border: 1px solid transparent;
  border-radius: 999px;
  background: var(--_ra-accent);
  color: var(--_ra-accent-text);
  font-family: var(--_ra-font-family);
  font-size: 14px;
  font-weight: 600;
  cursor: pointer;
  box-shadow: var(--_ra-shadow);
}

[part="trigger"]:focus-visible,
[part="submit-button"]:focus-visible,
[part="cancel-button"]:focus-visible,
.ra-close-btn:focus-visible,
.ra-select:focus-visible,
.ra-note-input:focus-visible,
.ra-ticket-link:focus-visible {
  outline: 2px solid var(--_ra-accent);
  outline-offset: 2px;
}

[part="backdrop"] {
  position: fixed;
  inset: 0;
  z-index: var(--_ra-z-index);
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 12px;
  background: rgba(17, 24, 39, 0.48);
}

[part="dialog"] {
  width: min(var(--_ra-modal-width), calc(100vw - 24px));
  max-height: calc(100vh - 24px);
  display: flex;
  flex-direction: column;
  background: var(--_ra-bg);
  color: var(--_ra-text);
  border: 1px solid var(--_ra-border);
  border-radius: var(--_ra-radius);
  box-shadow: var(--_ra-shadow);
  overflow: hidden;
  font-family: var(--_ra-font-family);
}

[part="header"] {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 14px 18px;
  border-bottom: 1px solid var(--_ra-border);
}

.ra-title {
  margin: 0;
  font-size: 16px;
  font-weight: 600;
  color: var(--_ra-text);
}

.ra-close-btn {
  appearance: none;
  border: 1px solid var(--_ra-border);
  border-radius: 6px;
  background: transparent;
  color: var(--_ra-text-muted);
  font-family: var(--_ra-font-family);
  font-size: 13px;
  padding: 4px 10px;
  cursor: pointer;
}

[part="body"] {
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding: 16px 18px;
  overflow-y: auto;
}

.ra-notice {
  margin: 0;
  padding: 10px 12px;
  border-radius: 8px;
  border: 1px solid var(--_ra-border);
  background: var(--_ra-surface);
  color: var(--_ra-text-muted);
  font-size: 12px;
  line-height: 1.45;
}

.ra-field {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.ra-label {
  font-size: 13px;
  font-weight: 600;
  color: var(--_ra-text);
}

.ra-select,
.ra-note-input {
  width: 100%;
  padding: 8px 10px;
  border: 1px solid var(--_ra-border);
  border-radius: 8px;
  background: var(--_ra-bg);
  color: var(--_ra-text);
  font-family: var(--_ra-font-family);
  font-size: 13px;
}

.ra-note-input {
  min-height: 76px;
  resize: vertical;
}

.ra-note-warning {
  margin: 0;
  padding: 8px 10px;
  border-radius: 8px;
  border: 1px solid var(--_ra-danger);
  background: var(--_ra-surface);
  color: var(--_ra-danger);
  font-size: 12px;
  font-weight: 600;
  line-height: 1.4;
}

.ra-note-meta {
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  gap: 8px;
  font-size: 12px;
  color: var(--_ra-text-muted);
}

.ra-note-sanitized {
  margin: 0;
  padding: 8px 10px;
  border-radius: 6px;
  border: 1px solid var(--_ra-border);
  background: var(--_ra-surface);
  color: var(--_ra-text);
  font-family: var(--_ra-mono-font);
  font-size: 11px;
  white-space: pre-wrap;
  word-break: break-word;
}

[part="preview"] {
  margin: 0;
  padding: 10px 12px;
  max-height: 180px;
  overflow: auto;
  border: 1px solid var(--_ra-border);
  border-radius: 8px;
  background: var(--_ra-surface);
  color: var(--_ra-text);
  font-family: var(--_ra-mono-font);
  font-size: 11px;
  line-height: 1.45;
  white-space: pre;
}

.ra-status-success {
  padding: 10px 12px;
  border-radius: 8px;
  border: 1px solid var(--_ra-success);
  background: var(--_ra-surface);
  color: var(--_ra-success);
  font-size: 13px;
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.ra-status-queued {
  padding: 10px 12px;
  border-radius: 8px;
  border: 1px solid var(--_ra-warning);
  background: var(--_ra-surface);
  color: var(--_ra-warning);
  font-size: 13px;
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.ra-status-title {
  margin: 0;
  font-weight: 600;
}

.ra-status-detail {
  margin: 0;
  color: var(--_ra-text);
  font-family: var(--_ra-mono-font);
  font-size: 12px;
  word-break: break-word;
}

.ra-ticket-link {
  color: var(--_ra-accent);
  font-weight: 600;
  font-size: 12px;
  width: fit-content;
}

.ra-status-error {
  padding: 10px 12px;
  border-radius: 8px;
  border: 1px solid var(--_ra-danger);
  background: var(--_ra-surface);
  color: var(--_ra-danger);
  font-size: 13px;
  display: flex;
  flex-direction: column;
  gap: 4px;
}

[part="footer"] {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 8px;
  padding: 12px 18px;
  border-top: 1px solid var(--_ra-border);
  background: var(--_ra-bg);
}

[part="cancel-button"],
[part="submit-button"] {
  padding: 8px 14px;
  border-radius: 8px;
  font-family: var(--_ra-font-family);
  font-size: 13px;
  font-weight: 600;
  cursor: pointer;
}

[part="cancel-button"] {
  border: 1px solid var(--_ra-border);
  background: transparent;
  color: var(--_ra-text);
}

[part="submit-button"] {
  border: 1px solid transparent;
  background: var(--_ra-accent);
  color: var(--_ra-accent-text);
}

[part="submit-button"]:disabled,
[part="cancel-button"]:disabled {
  opacity: 0.6;
  cursor: not-allowed;
}
`.trim();
