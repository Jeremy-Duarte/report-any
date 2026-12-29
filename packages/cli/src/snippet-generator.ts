import type { NamingConvention, PrivacyMode } from "@report-any/core";
import { formatEsmImport } from "./codegen.js";
import type { DetectedStackName } from "./stack-detector.js";

export interface GenerateSnippetOptions {
  stack: DetectedStackName;
  privacy_mode?: PrivacyMode;
  naming_convention?: NamingConvention;
  with_sidecar_example?: boolean;
  app_name?: string;
}

export interface GeneratedIntegrationSnippet {
  stack: DetectedStackName;
  privacy_mode: PrivacyMode;
  naming_convention: NamingConvention;
  install_command: string;
  setup_filename: string;
  setup_code: string;
  ui_snippet: string | null;
  ci_audit_snippet: string;
  notes: string[];
}

const VALID_STACKS: ReadonlySet<string> = new Set([
  "svelte",
  "react",
  "vue",
  "angular",
  "vanilla-html",
  "electron",
  "tauri",
  "node",
]);

export function normalizeStackName(raw: string): DetectedStackName {
  const lowered = raw.trim().toLowerCase();
  if (lowered === "html" || lowered === "vanilla" || lowered === "vanilla-html") {
    return "vanilla-html";
  }
  if (lowered === "electron-tauri") {
    return "tauri";
  }
  if (VALID_STACKS.has(lowered)) {
    return lowered as DetectedStackName;
  }
  throw new Error(
    `Stack no soportado: "${raw}". Usa uno de: ${Array.from(VALID_STACKS).join(", ")}.`,
  );
}

function buildCoreSetupCode(opts: {
  stack: DetectedStackName;
  privacyMode: PrivacyMode;
  namingConvention: NamingConvention;
  withSidecar: boolean;
  appName: string;
}): string {
  const platform =
    opts.stack === "electron"
      ? "electron"
      : opts.stack === "tauri"
        ? "tauri"
        : opts.stack === "node"
          ? "node"
          : "web";

  const coreImports = [
    "ConsoleTransport",
    "DomKeyOnlyRecorder",
    "ErrorRecorder",
    "MemoryStorageAdapter",
    "NavigationRecorder",
    "OfflineStorageTransport",
    "createReporter",
    ...(opts.withSidecar ? ["serializeReport", "type ReportV1", "type TransportAdapter", "type TransportContext", "type TransportResult"] : []),
  ];

  const isBrowserUi = opts.stack !== "node";
  const effectiveImports = isBrowserUi
    ? coreImports
    : coreImports.filter((name) => name !== "DomKeyOnlyRecorder" && name !== "NavigationRecorder");

  const lines: string[] = [formatEsmImport("@report-any/core", `{ ${effectiveImports.join(", ")} }`), ""];

  if (opts.withSidecar) {
    lines.push(
      "export class CustomSidecarTransport implements TransportAdapter {",
      '  readonly name = "custom-sidecar";',
      "  constructor(private readonly sidecarUrl: string) {}",
      "",
      "  async send(report: ReportV1, ctx: TransportContext): Promise<TransportResult> {",
      "    const payload = serializeReport(report, ctx.serialization);",
      "    const res = await fetch(`${this.sidecarUrl}/v1/incidents`, {",
      '      method: "POST",',
      "      headers: {",
      '        "Content-Type": "application/json; charset=utf-8",',
      '        "X-Report-Any-Id": ctx.idempotency_key,',
      '        "X-Report-Any-Fingerprint": report.error_fingerprint ?? "",',
      `        "X-Report-Any-Naming": ctx.serialization?.naming_convention ?? "${opts.namingConvention}",`,
      "      },",
      "      body: JSON.stringify(payload),",
      "      signal: ctx.signal,",
      "    });",
      "    if (!res.ok) {",
      "      return {",
      "        ok: false,",
      "        status_code: res.status,",
      "        retryable: res.status === 408 || res.status === 429 || res.status >= 500,",
      "      };",
      "    }",
      "    const body = (await res.json()) as { ticket_id?: string };",
      "    return {",
      "      ok: true,",
      "      status_code: res.status,",
      "      retryable: false,",
      '      ...(body.ticket_id ? { ticket_ref: { provider: "control-room", id: body.ticket_id, status: "open" } } : {}),',
      "    };",
      "  }",
      "}",
      "",
    );
  }

  const transportBlock = opts.withSidecar
    ? [
        "  transport: new OfflineStorageTransport({",
        '    inner: new CustomSidecarTransport("http://127.0.0.1:47120"),',
        "    storage: new MemoryStorageAdapter(),",
        "  }),",
      ]
    : ["  transport: new ConsoleTransport({ pretty: true }),"];

  lines.push(
    "export const reporter = createReporter({",
    `  app: { name: "${opts.appName}", version: "0.1.0", platform: "${platform}" },`,
    `  serialization: { naming_convention: "${opts.namingConvention}", transform_custom_keys: false },`,
    "  privacy: {",
    `    mode: "${opts.privacyMode}",`,
    '    key_policy: "data-attr-only",',
    '    unkeyed_behavior: "drop",',
    "  },",
    isBrowserUi
      ? "  recorders: [new DomKeyOnlyRecorder(), new NavigationRecorder(), new ErrorRecorder()],"
      : "  recorders: [new ErrorRecorder()],",
    ...transportBlock,
    "});",
    "",
  );

  return lines.join("\n");
}

function buildUiSnippet(stack: DetectedStackName, privacyMode: PrivacyMode): string | null {
  if (stack === "node") {
    return null;
  }

  const frameAttrs =
    privacyMode === "key-only-sanitized-note"
      ? 'locale="es" allow-sanitized-note'
      : 'locale="es"';

  switch (stack) {
    case "svelte":
      return [
        '<script lang="ts">',
        `  ${formatEsmImport("svelte", "{ onMount }")}`,
        `  ${formatEsmImport("@report-any/frame/register")}`,
        `  ${formatEsmImport("@report-any/frame", "type { ReportAnyFrameElement }")}`,
        `  ${formatEsmImport("./report-any.setup.js", "{ reporter }")}`,
        "",
        "  let frameEl: ReportAnyFrameElement | null = null;",
        "  onMount(() => {",
        "    reporter.start();",
        "    if (frameEl) {",
        "      frameEl.reporter = reporter;",
        '      frameEl.categories = [{ key: "ui.layout_broken", label: "Problema visual" }];',
        "    }",
        "    return () => reporter.stop();",
        "  });",
        "</script>",
        "",
        '<button type="button" data-ra-key="checkout.pay_submit">Pagar</button>',
        '<input type="password" data-ra-ignore autocomplete="current-password" />',
        `<report-any-frame bind:this={frameEl} ${frameAttrs}></report-any-frame>`,
      ].join("\n");

    case "react":
      return [
        formatEsmImport("react", "{ useEffect, useRef }"),
        formatEsmImport("@report-any/frame/register"),
        formatEsmImport("@report-any/frame", "type { ReportAnyFrameElement }"),
        formatEsmImport("./report-any.setup.js", "{ reporter }"),
        "",
        "export function SupportFrame() {",
        "  const frameRef = useRef<ReportAnyFrameElement | null>(null);",
        "  useEffect(() => {",
        "    reporter.start();",
        "    const el = frameRef.current;",
        "    if (el) {",
        "      el.reporter = reporter;",
        '      el.categories = [{ key: "ui.layout_broken", label: "Problema visual" }];',
        "    }",
        "    return () => reporter.stop();",
        "  }, []);",
        `  return <report-any-frame ref={frameRef} ${frameAttrs} />;`,
        "}",
      ].join("\n");

    case "vue":
      return [
        '<script setup lang="ts">',
        `  ${formatEsmImport("vue", "{ onBeforeUnmount, onMounted, ref }")}`,
        `  ${formatEsmImport("@report-any/frame/register")}`,
        `  ${formatEsmImport("@report-any/frame", "type { ReportAnyFrameElement }")}`,
        `  ${formatEsmImport("./report-any.setup.js", "{ reporter }")}`,
        "",
        "  const frameRef = ref<ReportAnyFrameElement | null>(null);",
        "  onMounted(() => {",
        "    reporter.start();",
        "    if (frameRef.value) {",
        "      frameRef.value.reporter = reporter;",
        '      frameRef.value.categories = [{ key: "ui.layout_broken", label: "Problema visual" }];',
        "    }",
        "  });",
        "  onBeforeUnmount(() => reporter.stop());",
        "</script>",
        "",
        "<template>",
        '  <button type="button" data-ra-key="checkout.pay_submit">Pagar</button>',
        '  <input type="password" data-ra-ignore autocomplete="current-password" />',
        `  <report-any-frame ref="frameRef" ${frameAttrs} />`,
        "</template>",
      ].join("\n");

    case "angular":
      return [
        formatEsmImport(
          "@angular/core",
          "{ AfterViewInit, CUSTOM_ELEMENTS_SCHEMA, Component, ElementRef, OnDestroy, ViewChild }",
        ),
        formatEsmImport("@report-any/frame/register"),
        formatEsmImport("@report-any/frame", "type { ReportAnyFrameElement }"),
        formatEsmImport("./report-any.setup.js", "{ reporter }"),
        "",
        "@Component({",
        '  selector: "app-support-frame",',
        "  standalone: true,",
        "  schemas: [CUSTOM_ELEMENTS_SCHEMA],",
        `  template: '<report-any-frame #raFrame ${frameAttrs}></report-any-frame>',`,
        "})",
        "export class SupportFrameComponent implements AfterViewInit, OnDestroy {",
        '  @ViewChild("raFrame", { static: true }) private readonly frameRef!: ElementRef<ReportAnyFrameElement>;',
        "  ngAfterViewInit(): void {",
        "    reporter.start();",
        "    this.frameRef.nativeElement.reporter = reporter;",
        '    this.frameRef.nativeElement.categories = [{ key: "ui.layout_broken", label: "Problema visual" }];',
        "  }",
        "  ngOnDestroy(): void {",
        "    reporter.stop();",
        "  }",
        "}",
      ].join("\n");

    case "vanilla-html":
    case "electron":
    case "tauri":
      return [
        '<button type="button" data-ra-key="checkout.pay_submit">Pagar</button>',
        '<input type="password" data-ra-ignore autocomplete="current-password" />',
        `<report-any-frame id="ra-frame" ${frameAttrs}></report-any-frame>`,
        '<script type="module">',
        `  ${formatEsmImport("@report-any/frame/register")}`,
        `  ${formatEsmImport("./report-any.setup.js", "{ reporter }")}`,
        "  reporter.start();",
        '  const frame = document.getElementById("ra-frame");',
        "  frame.reporter = reporter;",
        '  frame.categories = [{ key: "ui.layout_broken", label: "Problema visual" }];',
        "</script>",
      ].join("\n");
  }
}

export function generateIntegrationSnippet(
  options: GenerateSnippetOptions,
): GeneratedIntegrationSnippet {
  const privacyMode: PrivacyMode = options.privacy_mode ?? "key-only";
  const namingConvention: NamingConvention = options.naming_convention ?? "snake_case";
  const withSidecar = options.with_sidecar_example ?? (options.stack === "tauri" || options.stack === "electron");
  const appName = options.app_name ?? `${options.stack}-app`;

  const installCommand =
    options.stack === "node"
      ? "pnpm add @report-any/core"
      : "pnpm add @report-any/core @report-any/frame";

  const setupFilename = "report-any.setup.ts";
  const setupCode = buildCoreSetupCode({
    stack: options.stack,
    privacyMode,
    namingConvention,
    withSidecar,
    appName,
  });
  const uiSnippet = buildUiSnippet(options.stack, privacyMode);
  const ciAuditSnippet = [
    "# Snippet opcional de CI para auditar privacidad y cobertura data-ra-key",
    "name: report-any-audit",
    "on: [pull_request]",
    "jobs:",
    "  audit:",
    "    runs-on: ubuntu-latest",
    "    steps:",
    "      - uses: actions/checkout@v4",
    "      - uses: pnpm/action-setup@v4",
    "      - uses: actions/setup-node@v4",
    "        with:",
    '          node-version: "26.15.1"',
    "      - run: pnpm install --frozen-lockfile",
    "      - run: pnpm exec report-any audit --ui src --min-coverage 85 --format human",
    "",
  ].join("\n");

  const notes = [
    `Modo de privacidad configurado: ${privacyMode}.`,
    "No se incluye ningun campo de texto libre en modo key-only.",
    "Usa data-ra-key estaticos (nunca interpolaciones dinamicas) y data-ra-ignore en campos sensibles.",
    "Nunca incrustes secretos HMAC permanentes en el bundle frontend.",
  ];
  if (options.stack === "vue") {
    notes.push('En Vite/Vue configura compilerOptions.isCustomElement: tag => tag === "report-any-frame".');
  }
  if (options.stack === "electron") {
    notes.push("Manten contextIsolation: true y nodeIntegration: false; envia reportes via preload/IPC.");
  }
  if (options.stack === "tauri") {
    notes.push("En Tauri v2 usa IndexedDbStorageAdapter para la cola offline y un sidecar HTTP/IPC local.");
  }

  return {
    stack: options.stack,
    privacy_mode: privacyMode,
    naming_convention: namingConvention,
    install_command: installCommand,
    setup_filename: setupFilename,
    setup_code: setupCode,
    ui_snippet: uiSnippet,
    ci_audit_snippet: ciAuditSnippet,
    notes,
  };
}
