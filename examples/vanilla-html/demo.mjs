import {
  ConsoleTransport,
  DomKeyOnlyRecorder,
  ErrorRecorder,
  createReporter,
} from "@report-any/core";
import "@report-any/frame/register";

const statusEl = document.getElementById("status-line");
const outputEl = document.getElementById("console-output");
const frame = document.getElementById("ra-frame");
const errorBtn = document.getElementById("btn-simulate-error");
const openBtn = document.getElementById("btn-open-frame");
const themeBtn = document.getElementById("btn-toggle-theme");

function setStatus(text) {
  if (statusEl) {
    statusEl.textContent = text;
  }
}

const reporter = createReporter({
  app: {
    name: "vanilla-html-demo",
    version: "0.1.0",
    environment: "development",
    platform: "web",
  },
  privacy: {
    mode: "key-only",
    key_policy: "data-attr-only",
    unkeyed_behavior: "drop",
  },
  state_flags: {
    initial: {
      profile: "desktop",
    },
  },
  recorders: [new DomKeyOnlyRecorder(), new ErrorRecorder()],
  transport: new ConsoleTransport({
    pretty: true,
    prefix: "[report-any:demo]",
    logger: {
      info(message) {
        console.info(message);
        if (outputEl) {
          outputEl.textContent = String(message);
        }
      },
      log(message) {
        console.log(message);
        if (outputEl) {
          outputEl.textContent = String(message);
        }
      },
    },
  }),
});

reporter.start();

if (frame) {
  frame.reporter = reporter;
  frame.categories = [
    { key: "checkout.payment_failed", label: "Fallo de pago" },
    { key: "ui.layout_broken", label: "Problema visual" },
    { key: "ui.freeze", label: "Pantalla bloqueada" },
    { key: "demo.other", label: "Otro problema" },
  ];

  frame.addEventListener("ra:open", (event) => {
    setStatus(`Modal abierto (${event.detail?.category ?? "sin categoría"})`);
  });

  frame.addEventListener("ra:close", () => {
    setStatus("Modal cerrado");
  });

  frame.addEventListener("ra:submitted", (event) => {
    setStatus(`Reporte enviado: ${event.detail?.report_id ?? ""}`);
  });

  frame.addEventListener("ra:error", (event) => {
    setStatus(`Error: ${event.detail?.message ?? "fallo desconocido"}`);
  });
}

if (errorBtn) {
  errorBtn.addEventListener("click", () => {
    const sampleError = new Error("Timeout al confirmar con alice@example.com y token=demo_secret");
    void reporter.captureError(sampleError, { target_key: "checkout.pay_submit" });
    setStatus("Error sanitizado capturado en breadcrumbs");
  });
}

if (openBtn && frame) {
  openBtn.addEventListener("click", () => {
    frame.open("checkout.payment_failed");
  });
}

if (themeBtn) {
  themeBtn.addEventListener("click", () => {
    const root = document.documentElement;
    const isDark = root.getAttribute("data-theme") === "dark";
    if (isDark) {
      root.removeAttribute("data-theme");
    } else {
      root.setAttribute("data-theme", "dark");
    }
  });
}
