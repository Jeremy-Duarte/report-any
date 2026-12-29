# report-any

Motor de reportes de error y flujos reproducibles **privacy-first (Key-Only)** y con **cero dependencias de runtime** para Web, Electron, Tauri v2, Node 26 Active LTS y Bun.

`report-any` captura secuencias determinísticas de interacción (`breadcrumbs`), errores sanitizados con `error_fingerprint` SHA-256, `state_flags` bajo allowlist estricta y correlación opcional mediante tokens seudonimizados irreversibles (`usr_*`, `tnt_*`, `ent_*`, `dev_*`), sin leer jamás `input.value`, `innerText`, contraseñas, tokens, query strings ni montos comerciales.

## Paquetes del monorepo

| Paquete | Descripción | Dependencias de runtime | Entrypoints |
| --- | --- | --- | --- |
| `@report-any/core` | Motor headless (`Reporter`, `RingBuffer`, `OfflineQueue`, recorders Key-Only, `DefaultScrubberPlugin`, `Pseudonymizer`, `StateFlagsRegistry`, `computeErrorFingerprint`, `validator`, HMAC-SHA256 y transports) | `0` (`{}`) | `.` |
| `@report-any/frame` | Controlador headless `FrameController` y Web Component `<report-any-frame>` con Shadow DOM, tokens `--ra-*`, `::part()`, slots e i18n `es`/`en` | `0` (`{}`), peer `@report-any/core` | `.`, `./register` |
| `@report-any/cli` | CLI de 7 subcomandos y servidor MCP local `stdio` JSON-RPC 2.0 estrictamente read-only; empaquetado standalone sin dependencias transitivas | `0` (`{}`) | bin `report-any` |

## Invariantes de privacidad (3 capas fail-closed)

1. **Capa 1 — Captura Key-Only (default-deny):** nunca lee `.value`, `.defaultValue`, `.checked`, `.innerText`, `.textContent`, `.innerHTML`, `.outerHTML`, `.placeholder`, `.title`, `.ariaLabel`, `.dataset`, `FormData`, `clipboardData` ni `window.getSelection()`. `[data-ra-ignore]` descarta sin rastro; sin `[data-ra-key]` (o allowlist explícita) el evento se descarta.
2. **Capa 2 — Doble scrubber fail-closed:** `DefaultScrubberPlugin` v`1.0.0` se ejecuta **pre-storage** y **pre-transport** con 10 reglas (`jwt`, `bearer`, `pan` con Luhn, `email`, `secret_kv`, `query_param`, `phone`, `currency_amount`, `os_user_path` y `local_salt_leak`). Ante cualquier fallo lanza `ScrubberFailureError` y bloquea el envío/almacenamiento.
3. **Capa 3 — Firma HMAC-SHA256 opcional:** `HttpWebhookTransport` firma el buffer UTF-8 final (`timestamp.report_id.body`) con cabeceras anti-replay (`X-Report-Any-Timestamp`, `X-Report-Any-Signature`, `X-Report-Any-Key-Id`). En el CLI el secreto HMAC se lee **exclusivamente** desde variable de entorno (`--hmac-secret-env`).
4. **Seudonimización con salt local irreversible:** salt CSPRNG de 32 bytes con rotación por defecto cada `90` días (o `"session"`). El salt y los IDs crudos nunca entran en un reporte, cabecera ni log.

Consulta el detalle formal en [docs/privacy-model.md](docs/privacy-model.md).

## Requisitos

- **Node.js `>= 26.0.0`** (Active LTS fijado en `.nvmrc`: `26.15.1`).
- **`pnpm@10.33.0`** workspaces (endurecido en `.npmrc`: `ignore-scripts=true`, `strict-peer-dependencies=true`, `engine-strict=true`).

## Quickstart

```sh
# 1. Activar Node 26 Active LTS e instalar workspaces
nvm use 26.15.1
pnpm install --frozen-lockfile

# 2. Activar hooks locales de validacion de commits
sh scripts/setup-git-hooks.sh

# 3. Ejecutar el gate integral (typecheck, build + bundle CLI, zero-deps, schema, tests)
pnpm run verify
```

### Uso mínimo con `@report-any/core`

```ts
import {
  ConsoleTransport,
  DomKeyOnlyRecorder,
  ErrorRecorder,
  createReporter,
} from "@report-any/core";

const reporter = createReporter({
  app: { name: "mi-app", version: "1.0.0", platform: "web" },
  serialization: { naming_convention: "snake_case", transform_custom_keys: false },
  privacy: {
    mode: "key-only",
    key_policy: "data-attr-only",
    unkeyed_behavior: "drop",
  },
  recorders: [new DomKeyOnlyRecorder(), new ErrorRecorder()],
  transport: new ConsoleTransport({ pretty: true }),
});

reporter.start();
```

### Contrato JSON canónico

`schema/report.v1.json` (JSON Schema Draft 2020-12) y `ReportV1` son **100% `snake_case`**. Para integraciones externas que requieran `camelCase`, usa `serializeReport()` y `normalizeReportKeys()` de `@report-any/core` (`transform_custom_keys: false` por defecto preserva las claves de negocio en `metadata`, `meta` y `state_flags`).

## Comandos de `@report-any/cli`

| Comando | Propósito | Códigos de salida |
| --- | --- | --- |
| `report-any init [--dir <path>] [--dry-run] [--yes]` | Detecta el stack y genera plantilla Key-Only segura | `0` ok, `1` error |
| `report-any inspect <file> [--format human\|json] [--strict]` | Normaliza, valida y audita fugas residuales con `DefaultScrubberPlugin` | `0` limpio, `1` IO/esquema, `2` fuga PII |
| `report-any send <file> --endpoint <url> [--hmac-secret-env <VAR>] [--key-id <id>] [--naming-convention snake_case\|camelCase] [--timeout-ms <ms>] [--dry-run]` | Re-valida, re-scrubbea, serializa y envía vía `HttpWebhookTransport` (rechaza `--hmac-secret` en texto plano) | `0` enviado, `1` error |
| `report-any audit [--reports <path>] [--exclude <glob>]... [--ui <path>] [--allowlist <file>] [--min-coverage <pct>] [--format human\|json\|sarif] [--fail-on-warning]` | Auditoría de privacidad + cobertura `data-ra-key` UI con salida SARIF v2.1.0 | `0` ok, `1` uso/IO, `2` privacidad/esquema, `3` cobertura baja |
| `report-any export-test <report-file> --framework playwright\|cypress [--base-url <url>] [--out <file>] [--fixtures <json>] [--route-params <k=v,...>] [--mode regression\|repro] [--strict-locators]` | Exporta tests reproducibles con fixtures sintéticos sin PII | `0` ok, `1` error/locator estricto |
| `report-any replay <report-file> --base-url <url> [--driver dry-run\|cdp\|playwright] [--fixtures <json>] [--route-params <k=v,...>] [--cdp-url <url>] [--headed] [--slow-mo <ms>] [--timeout-ms <ms>] [--expect-error]` | Compila plan (`dry-run`), ejecuta vía `WebSocket` CDP nativo de Node 26 o delega a Playwright consumidor | `0` ok, `1` error/mismatch |
| `report-any mcp [--reports-dir <path>] [--project-dir <path>]` | Inicia servidor MCP local `stdio` JSON-RPC 2.0 estrictamente read-only | `0` cierre limpio, `1` error |

### Servidor MCP local read-only

`report-any mcp` expone **9 tools** y **6 resources** de solo lectura sobre `stdin`/`stdout` (NDJSON), con **cero escrituras a disco**, **cero red saliente**, confinamiento estricto con `fs.realpath` (bloquea `../` y symlinks escapados) y re-scrubbing en memoria en cada lectura. Consulta [docs/ai/mcp-setup.md](docs/ai/mcp-setup.md).

## Ejemplos ejecutables

- [examples/vanilla-html/](examples/vanilla-html/) — Demo HTML puro con `<report-any-frame>`, temas CSS y privacidad Key-Only.
- [examples/node-headless/](examples/node-headless/) — Uso headless en Node 26 con `HttpWebhookTransport` y firma HMAC local.
- [examples/custom-transport-sidecar/](examples/custom-transport-sidecar/) — Patrón desacoplado `PosSidecarTransport` con `OfflineStorageTransport` y `ticket_ref`.

## Documentación

### Para humanos
- [docs/architecture.md](docs/architecture.md) — Arquitectura end-to-end, contratos polimórficos y bundle standalone del CLI.
- [docs/privacy-model.md](docs/privacy-model.md) — Modelo formal de privacidad en 3 capas, Luhn, HMAC y rotación del salt local.
- [docs/frame-theming.md](docs/frame-theming.md) — Tokens `--ra-*`, `::part()`, slots, i18n y UX Key-Only de `<report-any-frame>`.
- Guías por stack: [Svelte](docs/guides/svelte.md) · [React](docs/guides/react.md) · [Vue](docs/guides/vue.md) · [Angular](docs/guides/angular.md) · [Vanilla HTML](docs/guides/vanilla-html.md) · [Electron / Tauri v2](docs/guides/electron-tauri.md)
- Guías operativas: [Transport custom / Sidecar](docs/guides/custom-transport-sidecar.md) · [Replay y auditoría en CI](docs/guides/replay-and-ci-audit.md)

### Para agentes IA
- [AGENTS.md](AGENTS.md) — Reglas obligatorias e invariantes duras del repositorio.
- [llms.txt](llms.txt) — Índice compacto de contexto IA.
- [schema/report.v1.json](schema/report.v1.json) — Contrato JSON Schema Draft 2020-12 anotado.
- [docs/ai/mcp-setup.md](docs/ai/mcp-setup.md) — Configuración y catálogo completo de tools/resources MCP.
- [docs/ai/playbook-integration.md](docs/ai/playbook-integration.md) — Playbook para integrar `report-any` sin introducir fugas.
- [docs/ai/playbook-triage-and-repro.md](docs/ai/playbook-triage-and-repro.md) — Playbook para triage por `error_fingerprint`, replay y verificación con `audit`.

## Gobernanza y licencia

- Commits, ramas y PRs: sigue literalmente [COMMIT.md](COMMIT.md) y `.gitmessage` (ramas `<tipo>/<issue>-<task>-<slug-corto>`, PR con cuerpo en texto plano sin Markdown y `Closes #<issue>`, nunca merge sin aprobación del dueño).
- Licencia: [LICENSE](LICENSE) (MIT).
