# Arquitectura de `report-any`

Este documento describe la arquitectura end-to-end de la v1 de `report-any`, sus contratos polimórficos sin dependencias de runtime, la serialización configurable y el empaquetado standalone de `@report-any/cli`.

## 1. Visión general del monorepo

```text
report-any/
├── schema/report.v1.json        # JSON Schema Draft 2020-12 (100% snake_case)
├── packages/
│   ├── core/                    # @report-any/core  — motor headless (0 deps)
│   ├── frame/                   # @report-any/frame — controlador + Web Component (0 deps)
│   └── cli/                     # @report-any/cli   — CLI + servidor MCP read-only (0 deps)
├── examples/                    # vanilla-html, node-headless, custom-transport-sidecar
├── docs/                        # arquitectura, privacidad, theming, guides/, ai/
└── scripts/                     # verify-zero-deps, verify-schema, bundle-cli-internal, hooks
```

### Requisitos base

- `pnpm@10.33.0` workspaces con `.npmrc` endurecido (`ignore-scripts=true`, `strict-peer-dependencies=true`, `engine-strict=true`).
- **Node >= 26.0.0** (`.nvmrc`: `26.15.1` Active LTS), aprovechando `fetch`, `WebSocket`, `crypto.subtle`, `AbortController`, `node:test`, `node:util` (`parseArgs`) y `node:http` nativos.
- **0 dependencias de runtime** en los tres paquetes (`scripts/verify-zero-deps.mjs`).

## 2. Flujo de datos end-to-end

```text
[UI / Runtime]
  └─ Recorders Key-Only (DomKeyOnly, Navigation, Error, NetworkMeta)
       │  resolveTargetKey() (default-deny) + sanitizeRoute()
       ▼
  [Doble barrera Capa 2 — pre-storage]
  DefaultScrubberPlugin v1.0.0 (+ scrubbers custom, fail-closed)
       │
       ▼
  RingBuffer (capacidad default 50, máx. 200)
       │
       ├─ StateFlagsRegistry (allowlist estricta: boolean / enum / semver)
       ├─ Pseudonymizer (salt local CSPRNG 32B -> usr_*, tnt_*, ent_*, dev_*)
       └─ computeErrorFingerprint() (SHA-256 canónico determinístico)
       │
       ▼
  ReportV1 (100% snake_case) + validateReport()
       │
       ▼
  [Doble barrera Capa 2 — pre-transport]
  DefaultScrubberPlugin v1.0.0 (+ scrubbers custom, fail-closed)
       │
       ▼
  TransportAdapter (HttpWebhook | OfflineStorage | Console | Custom)
       │  serializeReport(report, { naming_convention, transform_custom_keys })
       │  Firma HMAC-SHA256 opcional (Capa 3)
       ▼
  [Receptor / Sidecar / Queue]  ──ticket_ref──▶  attachTicketRef()
```

## 3. Interfaces polimórficas puras (`@report-any/core`)

1. **`RecorderPlugin`:** `start(ctx)` / `stop()`. Recibe un `RecorderContext` seguro con `record`, `captureError`, `sanitizeRoute` y `resolveTargetKey`.
   - Implementaciones v1: `DomKeyOnlyRecorder`, `NavigationRecorder`, `ErrorRecorder`, `NetworkMetaRecorder`.
2. **`ScrubberPlugin`:** `scrub<T>(input): ScrubResult<T>`. `DefaultScrubberPlugin` se antepone siempre y no puede desactivarse; cualquier excepción se transforma en `ScrubberFailureError`.
3. **`StorageAdapter`:** `list()`, `put(item)`, `remove(report_id)`, `clear()`.
   - Implementaciones v1: `MemoryStorageAdapter`, `LocalStorageAdapter` (clave aislada del salt), `IndexedDbStorageAdapter`.
4. **`TransportAdapter`:** `send(report, ctx): Promise<TransportResult>`.
   - Implementaciones v1: `HttpWebhookTransport`, `OfflineStorageTransport` (decorador sobre `OfflineQueue` con evicción `drop-oldest`, límites 100 items / 2 MiB / 64 KiB y backoff exponencial con jitter), `ConsoleTransport`.
5. **`SaltStorageAdapter`:** `load()`, `save(record)`, `clear()`. Almacena únicamente `{ salt_hex, epoch, created_at_ms }` fuera de la cola de reportes (`MemorySaltAdapter`, `LocalStorageSaltAdapter`, o adaptador host respaldado por OS keystore / archivo `0600`).

## 4. Contrato JSON canónico y serialización configurable

- `schema/report.v1.json` y `ReportV1` utilizan exclusivamente **`snake_case`**.
- `packages/core/src/serialization.ts` usa una tabla estática bidireccional sin heurísticas ambiguas:
  - `serializeReport(report, { naming_convention, transform_custom_keys })`: por defecto `"snake_case"` y `transform_custom_keys: false`.
  - `normalizeReportKeys(rawPayload, { transform_custom_keys })`: convierte entradas externas `camelCase` a `snake_case` canónico antes de validar y auditar.
- `transform_custom_keys: false` preserva intactas las claves propias de negocio en `metadata`, `meta` (de `breadcrumbs` y `ticket_ref`) y `state_flags` custom.

## 5. `error_fingerprint` y vínculo `ticket_ref`

- `computeErrorFingerprint()` canonicaliza:
  ```text
  v1|<route>|target_key|<error.name>|<normalized_message>|<top_in_app_file>:<fn>
  ```
  Reemplaza timestamps ISO, UUIDs, JWTs, hashes hex, tokens largos y números volátiles, y excluye `line`/`column` para agrupar duplicados tras refactors menores.
- Todo reporte con `error` exige `error_fingerprint` (verificado por esquema y por `validator.ts`).
- `ticket_ref` soporta `control-room`, `github`, `linear`, `jira` y `custom`. Los transportes pueden devolver `ticket_ref` en `TransportResult` y `Reporter` lo adjunta inmutablemente con `attachTicketRef()`.

## 6. Arquitectura en 2 capas de `@report-any/frame`

1. **`FrameController` (`src/controller.ts`):** máquina de estados pura (`closed | open | submitting | submitted | error`), sin dependencia DOM, reutilizable en UIs custom y tests unitarios.
2. **`ReportAnyFrameElement` (`src/element.ts`):** Web Component `<report-any-frame>` con Shadow DOM (`mode: "open"`). Entrypoint `.` sin side effects y `./register` para auto-registro.
   - Modo `key-only`: cero `<input>` y cero `<textarea>` en el Shadow DOM; solo selector cerrado de categorías y vista previa JSON sanitizada en solo lectura.
   - Modo `key-only-sanitized-note`: exige doble opt-in explícito (`Reporter` + atributo `allow-sanitized-note`), `maxlength="500"`, aviso anti-PII y redacción en vivo.

## 7. Empaquetado standalone de `@report-any/cli`

El comando `pnpm run build` ejecuta `tsc -b && node scripts/bundle-cli-internal.mjs`:

1. Copia `packages/core/dist/src/**` a `packages/cli/dist/internal-core/`.
2. Reescribe imports/exports de `@report-any/core` dentro de `packages/cli/dist/src/**/*.{js,d.ts}` hacia la ruta relativa a `internal-core/index.js`.
3. Embebe `schema/report.v1.json`, `docs/privacy-model.md`, `docs/architecture.md`, `llms.txt`, `docs/ai/*.md` y un `docs/integration-guide.md` resumido dentro de `packages/cli/dist/assets/`.
4. Marca `packages/cli/dist/src/bin.js` ejecutable (`0o755`).

Resultado: `packages/cli/dist/` se ejecuta de forma completamente standalone sin `node_modules` ni dependencias transitivas, y el servidor MCP puede servir sus 6 resources incluso fuera del monorepo.

## 8. Patrón desacoplado de sidecar (`PosSidecarTransport`)

`report-any` no importa ni conoce aplicaciones consumidoras. Para integrar un sidecar local (por ejemplo en Tauri v2 o Electron), el consumidor implementa `TransportAdapter` y lo envuelve con `OfflineStorageTransport`:

- Serializa con `serializeReport(report, ctx.serialization)`.
- Envía `X-Report-Any-Id`, `X-Report-Any-Fingerprint` y `X-Report-Any-Naming`.
- Convierte respuestas HTTP `408`/`429`/`5xx` en `{ retryable: true }`.
- Mapea el ticket creado/fusionado a `ticket_ref`.

Ver [examples/custom-transport-sidecar/](../examples/custom-transport-sidecar/) y [docs/guides/custom-transport-sidecar.md](guides/custom-transport-sidecar.md).
