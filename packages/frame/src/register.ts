import { defineReportAnyFrame } from "./element.js";

if (typeof globalThis.customElements !== "undefined") {
  defineReportAnyFrame();
}

export * from "./index.js";
