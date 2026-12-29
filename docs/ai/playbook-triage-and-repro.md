# Playbook IA: triage por `error_fingerprint`, replay y exportación de tests

Usa este flujo cuando un agente de IA necesite investigar reportes existentes, agrupar duplicados, vincular un ticket y generar un test reproducible sin exponer PII.

## Paso 1 — Listar y agrupar por `error_fingerprint`

- Con MCP: llama `list_reports` (filtrable por `category`, `fingerprint` y `limit`).
- Agrupa reportes que compartan el mismo `error_fingerprint` SHA-256 antes de proponer fixes, y revisa si ya existe `ticket_ref.id` para evitar duplicados.
- Lee `report-any://schema/report.v1.json` si necesitas verificar campos permitidos.

## Paso 2 — Inspeccionar y validar privacidad

- Con MCP: llama `inspect_report` con `{ filename, naming_convention: "snake_case" }` (o lee `report-any://reports/{filename}`).
- En CLI:
  ```sh
  report-any inspect path/to/report.json --format json
  ```
- Verifica `state_flags` (`offline`, `profile`, `low_ram`, `app_version`), `subject` seudonimizado (`usr_*`, `tnt_*`, `ent_*`, `dev_*`, `salt_epoch`) y `privacy.redaction_count` / `redacted_rules`.
- Si `inspect` devuelve exit `2`, reporta la fuga residual sin copiar jamás valores sensibles.

## Paso 3 — Construir pasos y plan de replay determinístico

- Con MCP:
  1. `build_repro_steps` `{ filename }` → secuencia legible.
  2. `build_replay_plan` `{ filename, base_url, route_params, fixtures }` → locators resueltos y placeholders sintéticos.
  3. `export_test_snippet` `{ filename, framework: "playwright" | "cypress", base_url, route_params, fixtures }` → código fuente del test sin escribir en disco.
- En CLI:
  ```sh
  report-any replay report.json --base-url http://127.0.0.1:4173 --driver dry-run
  report-any export-test report.json --framework playwright --base-url http://127.0.0.1:4173 --mode repro
  ```
- Para reproducir contra Chromium en Node 26:
  ```sh
  report-any replay report.json --base-url http://127.0.0.1:4173 --driver cdp --cdp-url http://127.0.0.1:9222 --expect-error
  ```

## Paso 4 — Validar payloads nuevos antes de enviar o guardar

- Con MCP: llama `validate_report_payload` con `{ payload, naming_convention }`.
- En CLI / CI:
  ```sh
  report-any audit --reports ./fixtures/reports --format sarif
  ```

## Prompt sugerido para triage

```text
Usa el servidor MCP de report-any (read-only) siguiendo docs/ai/playbook-triage-and-repro.md.
Lista los reportes agrupados por error_fingerprint, inspecciona el más reciente verificando state_flags y ausencia de fugas,
genera build_repro_steps, build_replay_plan y export_test_snippet para playwright usando fixtures sintéticos sin PII.
Si algún breadcrumb tiene locator anonymous/no resuelto, señálalo explícitamente para añadir data-ra-key.
```
