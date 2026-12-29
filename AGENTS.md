# AGENTS.md — Normas obligatorias para agentes IA en `report-any`

Estas reglas son **invariantes duras** del repositorio. Todo agente que modifique código, esquema, pruebas o documentación debe cumplirlas sin excepciones.

## 1. Tooling y runtime

- **Gestor de paquetes:** `pnpm` workspaces (`pnpm@10.33.0` en `packageManager`). No usar `npm` ni `yarn` para instalar dependencias ni generar lockfiles.
- **Seguridad `pnpm`:** mantener `.npmrc` con `ignore-scripts=true`, `strict-peer-dependencies=true` y `engine-strict=true`. En CI usar `pnpm install --frozen-lockfile`.
- **Runtime mínimo:** **Node >= 26.0.0** (Active LTS fijado en `.nvmrc`: `26.15.1`). No alterar `nvm alias default` global del usuario.
- **Gate integral obligatorio:** antes de abrir o actualizar un PR debe pasar `pnpm run verify` (`typecheck`, `build` incluyendo `scripts/bundle-cli-internal.mjs`, `verify:zero-deps`, `verify:schema`, `test` sobre `core`, `frame` y `cli`) con 0 fallos y 0 omitidos.

## 2. Política de cero dependencias de runtime y bundle CLI standalone

- El monorepo tiene 3 paquetes: `@report-any/core`, `@report-any/frame` y `@report-any/cli`.
- `packages/*/package.json` **no** puede declarar `dependencies` no vacías ni `optionalDependencies` ni `bundledDependencies`.
- Los archivos en `packages/*/src/` solo pueden importar módulos `node:*`, rutas relativas (`./`, `../`) o `@report-any/core` (únicamente en paquetes hermanos permitidos).
- Nota sobre `scripts/verify-zero-deps.mjs`: evita escribir cadenas con sentencias de importación de paquetes externos en literales/templates dentro de `packages/*/src/`; usa helpers de generación de código (`packages/cli/src/codegen.ts`).
- `scripts/bundle-cli-internal.mjs` copia `packages/core/dist/src/**` a `packages/cli/dist/internal-core/` y los assets (`schema/report.v1.json` y docs embebidos) a `packages/cli/dist/assets/`, garantizando que `@report-any/cli` se ejecute standalone sin `node_modules`.
- `devDependencies` raíz solo contiene `typescript` y `@types/node`.

## 3. Invariantes de privacidad (fail-closed)

- **Modo por defecto `key-only`:** prohibido leer `input.value`, `defaultValue`, `valueAsNumber`, `valueAsDate`, `checked`, `selectedOptions`, `innerText`, `textContent`, `innerHTML`, `outerHTML`, `placeholder`, `title`, `ariaLabel`, `dataset`, `event.data`, `event.key`, `event.code`, `window.getSelection()`, `FormData` o `clipboardData`.
- **Default-deny:** un elemento sin `[data-ra-key]` (ni allowlist explícita en `strict-allowlist`) se descarta (`drop`). El modo `anonymous-tag` jamás se permite en elementos editables (`input`, `textarea`, `select`, `[contenteditable]`). `[data-ra-ignore]` descarta sin rastro.
- **Claves `data-ra-key` estáticas:** prohibido interpolar variables de usuario o datos dinámicos en `data-ra-key` (detectado como hallazgo crítico `unsafe-dynamic-ra-key` por `report-any audit`).
- **Doble scrubber fail-closed:** `DefaultScrubberPlugin` v`1.0.0` se ejecuta pre-storage y pre-transport. Si un scrubber falla, debe lanzarse `ScrubberFailureError`; nunca guardar ni enviar un reporte sin sanitizar.
- **Salt local irreversible:** la seudonimización usa 32 bytes CSPRNG con rotación por defecto cada `90` días (o `"session"`). El salt local y los IDs crudos **nunca** pueden aparecer en reportes, cabeceras, logs ni exports. `local_salt_leak` actúa como segunda barrera en memoria.
- **`state_flags` con allowlist estricta:** solo flags `boolean`, `enum` o `semver` explícitamente registrados; nunca texto libre ni claves prohibidas.
- **`user_note`:** prohibida en modo `key-only`; solo permitida bajo opt-in explícito `key-only-sanitized-note` (y en `@report-any/frame` con `allow-sanitized-note`).
- **Seguridad HMAC en CLI:** `report-any send` solo acepta el secreto HMAC desde variable de entorno (`--hmac-secret-env <VAR>`) y rechaza explícitamente cualquier flag `--hmac-secret` en texto plano.
- **Servidor MCP estrictamente read-only:** `report-any mcp` no puede escribir a disco ni emitir tráfico de red saliente; toda ruta de lectura se confina con `path.resolve` + `fs.realpath` contra `--reports-dir` y `--project-dir`, y todo reporte se normaliza y re-scrubbea en memoria antes de devolverse.

## 4. Contrato JSON canónico

- `schema/report.v1.json` (JSON Schema Draft 2020-12) y `ReportV1` son **100% `snake_case`**.
- Todo reporte con `error` requiere `error_fingerprint` (SHA-256 canónico determinístico).
- Para integraciones externas que requieran `camelCase`, usar `serializeReport()` y `normalizeReportKeys()` de `@report-any/core`. Por defecto `transform_custom_keys: false` preserva las claves de negocio en `metadata`, `meta` y `state_flags` custom.
- Toda modificación al esquema o a los ejemplos en `schema/` debe pasar `pnpm run verify:schema`.

## 5. Gobernanza de commits, ramas y PRs

- Seguir literalmente `COMMIT.md` y `.gitmessage`:
  - Encabezado `<tipo>(<modulo>): <descripcion corta en imperativo, max 72 caracteres>`, en español, minúsculas (salvo siglas permitidas), sin punto final.
  - Línea 2 en blanco y cuerpo obligatorio con viñetas (`- ...`).
  - Sin `Co-authored-by`. Pie recomendado: `Refs: #<issue> | Spec: <FR/NFR/ADR>`.
- Activar hooks locales con `sh scripts/setup-git-hooks.sh` antes de commitear.
- **Estrategia de ramas (Regla #8):** nunca desarrollar directo en `main` (salvo inicialización Fase 0). Usar `<tipo>/<issue>-<task>-<slug-corto>`, commits atómicos, PR con título en formato de commit y cuerpo estrictamente en **texto plano (sin Markdown)** con pruebas y `Closes #<issue>`.
- **Nunca hacer merge del PR** sin checks verdes, 0 hallazgos CRITICAL/HIGH y aprobación explícita del dueño.

## 6. Convenciones TypeScript y contexto IA

- ESM puro (`"type": "module"`, extensiones `.js` en imports relativos, `import type` por `verbatimModuleSyntax`).
- `strict`, `exactOptionalPropertyTypes`, `noUncheckedIndexedAccess` y `noImplicitOverride` activos en `tsconfig.base.json`.
- Pruebas con `node:test` y `node:assert/strict` sobre artefactos compilados en `dist/`.
- Contexto compacto y playbooks operativos: [llms.txt](llms.txt), [docs/ai/mcp-setup.md](docs/ai/mcp-setup.md), [docs/ai/playbook-integration.md](docs/ai/playbook-integration.md) y [docs/ai/playbook-triage-and-repro.md](docs/ai/playbook-triage-and-repro.md).
