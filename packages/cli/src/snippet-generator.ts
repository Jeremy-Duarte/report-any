import type { NamingConvention, PrivacyMode } from "@report-any/core";
import { formatEsmImport } from "./codegen.js";
import type {
  DetectedProjectStack,
  DetectedStackName,
  PackageManagerName,
} from "./stack-detector.js";

export interface GenerateSnippetOptions {
  stack: DetectedStackName;
  ui_framework?: DetectedProjectStack["ui_framework"];
  package_manager?: PackageManagerName;
  has_typescript?: boolean;
  setup_filename?: string;
  ui_audit_dir?: string;
  is_sveltekit?: boolean;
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

function buildInstallCommand(
  packageManager: PackageManagerName | undefined,
  packages: readonly string[],
): string {
  const pkgList = packages.join(" ");
  switch (packageManager) {
    case "npm":
    case "unknown":
      return `npm install ${pkgList}`;
    case "bun":
      return `bun add ${pkgList}`;
    case "yarn":
      return `yarn add ${pkgList}`;
    case "pnpm":
    case undefined:
      return `pnpm add ${pkgList}`;
  }
}

function buildCoreSetupCode(opts: {
  stack: DetectedStackName;
  hasTypescript: boolean;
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

  const isBrowserUi = opts.stack !== "node";
  const storageAdapter =
    opts.stack === "tauri" ? "IndexedDbStorageAdapter" : "MemoryStorageAdapter";

  const coreImports: string[] = [];
  if (isBrowserUi) {
    coreImports.push("DomKeyOnlyRecorder");
  }
  coreImports.push("ErrorRecorder");
  if (isBrowserUi) {
    coreImports.push("NavigationRecorder");
  }
  if (opts.withSidecar) {
    coreImports.push(storageAdapter, "OfflineStorageTransport", "createReporter", "serializeReport");
    if (opts.hasTypescript) {
      coreImports.push(
        "type ReportV1",
        "type TransportAdapter",
        "type TransportContext",
        "type TransportResult",
      );
    }
  } else {
    coreImports.push("ConsoleTransport", "createReporter");
  }

  coreImports.sort((a, b) => a.localeCompare(b));

  const lines: string[] = [formatEsmImport("@report-any/core", `{ ${coreImports.join(", ")} }`), ""];

  if (opts.withSidecar) {
    if (opts.hasTypescript) {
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
    } else {
      lines.push(
        "export class CustomSidecarTransport {",
        '  name = "custom-sidecar";',
        "  constructor(sidecarUrl) {",
        "    this.sidecarUrl = sidecarUrl;",
        "  }",
        "",
        "  async send(report, ctx) {",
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
        "    const body = await res.json();",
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
  }

  const transportBlock = opts.withSidecar
    ? [
        "  transport: new OfflineStorageTransport({",
        '    inner: new CustomSidecarTransport("http://127.0.0.1:47120"),',
        `    storage: new ${storageAdapter}(),`,
        "  }),",
      ]
    : ["  transport: new ConsoleTransport({ pretty: true }),"];

  lines.push(
    "export const reporter = createReporter({",
    `  app: { name: "${opts.appName}", version: "0.1.0", platform: "${platform}" },`,
    ...(opts.stack === "electron" || opts.stack === "tauri"
      ? [`  environment: { runtime: "${opts.stack}" },`]
      : []),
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

function resolveSetupImportPath(opts: {
  effectiveUi: Exclude<DetectedStackName, "node">;
  setupFilename: string;
  hasTypescript: boolean;
  isSveltekit: boolean;
}): string {
  const normalized = opts.setupFilename.replace(/^\.\//, "");
  if (opts.isSveltekit && normalized.startsWith("src/lib/")) {
    const base = normalized.slice("src/lib/".length);
    const target = opts.hasTypescript ? base.replace(/\.ts$/, ".js") : base;
    return `$lib/${target}`;
  }

  if (
    opts.effectiveUi === "vanilla-html" ||
    opts.effectiveUi === "electron" ||
    opts.effectiveUi === "tauri"
  ) {
    const target = opts.hasTypescript ? normalized.replace(/\.ts$/, ".js") : normalized;
    return `./${target}`;
  }

  const rel = normalized.startsWith("src/") ? normalized.slice(4) : normalized;
  const target = opts.hasTypescript ? rel.replace(/\.ts$/, ".js") : rel;
  return `./${target}`;
}

function buildUiSnippet(opts: {
  stack: DetectedStackName;
  uiFramework: DetectedProjectStack["ui_framework"];
  hasTypescript: boolean;
  setupFilename: string;
  isSveltekit: boolean;
  privacyMode: PrivacyMode;
}): string | null {
  if (opts.stack === "node") {
    return null;
  }

  const effectiveUi: Exclude<DetectedStackName, "node"> =
    (opts.stack === "tauri" || opts.stack === "electron") && opts.uiFramework
      ? opts.uiFramework
      : opts.stack;

  const setupImportPath = resolveSetupImportPath({
    effectiveUi,
    setupFilename: opts.setupFilename,
    hasTypescript: opts.hasTypescript,
    isSveltekit: opts.isSveltekit,
  });

  const frameAttrs =
    opts.privacyMode === "key-only-sanitized-note"
      ? 'locale="es" allow-sanitized-note'
      : 'locale="es"';

  switch (effectiveUi) {
    case "svelte":
      if (!opts.hasTypescript) {
        return [
          "<script>",
          `  ${formatEsmImport("svelte", "{ onMount }")}`,
          `  ${formatEsmImport("@report-any/frame/register")}`,
          `  ${formatEsmImport(setupImportPath, "{ reporter }")}`,
          "",
          "  let frameEl = null;",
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
      }
      return [
        '<script lang="ts">',
        `  ${formatEsmImport("svelte", "{ onMount }")}`,
        `  ${formatEsmImport("@report-any/frame/register")}`,
        `  ${formatEsmImport("@report-any/frame", "type { ReportAnyFrameElement }")}`,
        `  ${formatEsmImport(setupImportPath, "{ reporter }")}`,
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
      if (!opts.hasTypescript) {
        return [
          formatEsmImport("react", "{ useEffect, useRef }"),
          formatEsmImport("@report-any/frame/register"),
          formatEsmImport(setupImportPath, "{ reporter }"),
          "",
          "export function SupportFrame() {",
          "  const frameRef = useRef(null);",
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
      }
      return [
        formatEsmImport("react", "{ useEffect, useRef }"),
        formatEsmImport("@report-any/frame/register"),
        formatEsmImport("@report-any/frame", "type { ReportAnyFrameElement }"),
        formatEsmImport(setupImportPath, "{ reporter }"),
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
      if (!opts.hasTypescript) {
        return [
          "<script setup>",
          `  ${formatEsmImport("vue", "{ onBeforeUnmount, onMounted, ref }")}`,
          `  ${formatEsmImport("@report-any/frame/register")}`,
          `  ${formatEsmImport(setupImportPath, "{ reporter }")}`,
          "",
          "  const frameRef = ref(null);",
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
      }
      return [
        '<script setup lang="ts">',
        `  ${formatEsmImport("vue", "{ onBeforeUnmount, onMounted, ref }")}`,
        `  ${formatEsmImport("@report-any/frame/register")}`,
        `  ${formatEsmImport("@report-any/frame", "type { ReportAnyFrameElement }")}`,
        `  ${formatEsmImport(setupImportPath, "{ reporter }")}`,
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
        formatEsmImport(setupImportPath, "{ reporter }"),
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
        `  ${formatEsmImport(setupImportPath, "{ reporter }")}`,
        "  reporter.start();",
        '  const frame = document.getElementById("ra-frame");',
        "  frame.reporter = reporter;",
        '  frame.categories = [{ key: "ui.layout_broken", label: "Problema visual" }];',
        "</script>",
      ].join("\n");
  }
}

function buildCiAuditSnippet(
  packageManager: PackageManagerName | undefined,
  uiAuditDir: string,
): string {
  const setupSteps: string[] = ["      - uses: actions/checkout@v4"];
  let installCmd: string;
  let auditCmd: string;

  switch (packageManager) {
    case "npm":
    case "unknown":
      setupSteps.push(
        "      - uses: actions/setup-node@v4",
        "        with:",
        '          node-version: "26.15.1"',
      );
      installCmd = "npm ci";
      auditCmd = `npx report-any audit --ui ${uiAuditDir} --min-coverage 85 --format human`;
      break;
    case "bun":
      setupSteps.push("      - uses: oven-sh/setup-bun@v2");
      installCmd = "bun install --frozen-lockfile";
      auditCmd = `bunx report-any audit --ui ${uiAuditDir} --min-coverage 85 --format human`;
      break;
    case "yarn":
      setupSteps.push(
        "      - uses: actions/setup-node@v4",
        "        with:",
        '          node-version: "26.15.1"',
      );
      installCmd = "yarn install --frozen-lockfile";
      auditCmd = `yarn report-any audit --ui ${uiAuditDir} --min-coverage 85 --format human`;
      break;
    case "pnpm":
    case undefined:
      setupSteps.push(
        "      - uses: pnpm/action-setup@v4",
        "      - uses: actions/setup-node@v4",
        "        with:",
        '          node-version: "26.15.1"',
      );
      installCmd = "pnpm install --frozen-lockfile";
      auditCmd = `pnpm exec report-any audit --ui ${uiAuditDir} --min-coverage 85 --format human`;
      break;
  }

  return [
    "# Snippet opcional de CI para auditar privacidad y cobertura data-ra-key",
    "name: report-any-audit",
    "on: [pull_request]",
    "jobs:",
    "  audit:",
    "    runs-on: ubuntu-latest",
    "    steps:",
    ...setupSteps,
    `      - run: ${installCmd}`,
    `      - run: ${auditCmd}`,
    "",
  ].join("\n");
}

export function generateIntegrationSnippet(
  options: GenerateSnippetOptions,
): GeneratedIntegrationSnippet {
  const privacyMode: PrivacyMode = options.privacy_mode ?? "key-only";
  const namingConvention: NamingConvention = options.naming_convention ?? "snake_case";
  const hasTypescript = options.has_typescript ?? true;
  const withSidecar =
    options.with_sidecar_example ?? (options.stack === "tauri" || options.stack === "electron");
  const appName = options.app_name ?? `${options.stack}-app`;
  const uiAuditDir = options.ui_audit_dir ?? "src";
  const isSveltekit = options.is_sveltekit ?? false;

  const recommendedPackages =
    options.stack === "node" ? ["@report-any/core"] : ["@report-any/core", "@report-any/frame"];
  const installCommand = buildInstallCommand(options.package_manager, recommendedPackages);

  const setupFilename =
    options.setup_filename ?? (hasTypescript ? "report-any.setup.ts" : "report-any.setup.mjs");
  const setupCode = buildCoreSetupCode({
    stack: options.stack,
    hasTypescript,
    privacyMode,
    namingConvention,
    withSidecar,
    appName,
  });
  const uiSnippet = buildUiSnippet({
    stack: options.stack,
    uiFramework: options.ui_framework ?? null,
    hasTypescript,
    setupFilename,
    isSveltekit,
    privacyMode,
  });
  const ciAuditSnippet = buildCiAuditSnippet(options.package_manager, uiAuditDir);

  const notes = [
    `Modo de privacidad configurado: ${privacyMode}.`,
    "No se incluye ningun campo de texto libre en modo key-only.",
    "Usa data-ra-key estaticos (nunca interpolaciones dinamicas) y data-ra-ignore en campos sensibles.",
    "Nunca incrustes secretos HMAC permanentes en el bundle frontend.",
  ];
  if (options.stack === "vue" || options.ui_framework === "vue") {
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
