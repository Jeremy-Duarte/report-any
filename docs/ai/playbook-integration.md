# Playbook IA: integración segura de `report-any`

Usa este flujo cuando un agente de IA necesite integrar `@report-any/core` y `@report-any/frame` o anotar atributos `data-ra-key` en una aplicación existente sin introducir fugas de privacidad.

## Paso 1 — Detectar el stack

- Con MCP: llama `detect_project_stack`.
- Sin MCP: ejecuta `report-any init --dir . --dry-run`.
- Revisa gestor de paquetes (`pnpm` recomendado), framework UI (Svelte, React, Vue, Angular, Vanilla HTML), host desktop (Electron o Tauri v2) y si existe TypeScript.

## Paso 2 — Generar integración base Key-Only

- Con MCP: llama `generate_integration_snippet` con `{ stack, privacy_mode: "key-only", naming_convention: "snake_case" }` (añade `with_sidecar_example: true` si la app envía a un sidecar local).
- Verifica las invariantes antes de escribir código:
  - `privacy.mode` debe ser `"key-only"` (salvo petición explícita de doble opt-in `"key-only-sanitized-note"` + `allow-sanitized-note`).
  - `key_policy: "data-attr-only"` y `unkeyed_behavior: "drop"`.
  - Nunca incluir secretos HMAC en bundles frontend públicos ni en flags de CLI.
  - Nunca leer `input.value`, `innerText`, `textContent`, `placeholder`, `ariaLabel`, `FormData` ni `clipboardData`.

## Paso 3 — Anotar elementos interactivos con `data-ra-key`

- Agrega `data-ra-key` estáticos en minúsculas que cumplan `^[a-z][a-z0-9._:-]{0,127}$` en botones, enlaces, formularios e inputs críticos.
- **Regla crítica:** nunca interpoles variables de usuario, correos, nombres ni IDs reales en `data-ra-key`.
- Envuelve formularios o campos de contraseñas/tarjetas/OTP con `data-ra-ignore` si no deben registrar interacción.
- Parametriza `route_patterns` para evitar rutas con segmentos ambiguos.

## Paso 4 — Auditar con cero tolerancia a fugas

- Con MCP: llama `audit_privacy_and_coverage` con `ui_subpath` y `min_coverage`.
- En CLI / CI:
  ```sh
  report-any audit --ui src --min-coverage 85 --format human
  ```
- Si devuelve exit `2`: corrige inmediatamente cualquier `unsafe-dynamic-ra-key`, `invalid-ra-key` o `privacy-leak`.
- Si devuelve exit `3`: añade `data-ra-key` estáticos o `data-ra-ignore` (o `--allowlist`) hasta superar `--min-coverage`.

## Prompt sugerido para integración

```text
Integra report-any en modo key-only estricto siguiendo docs/ai/playbook-integration.md.
Primero ejecuta detect_project_stack y generate_integration_snippet.
Añade data-ra-key estáticos (nunca interpolaciones dinámicas) y data-ra-ignore en campos sensibles.
No leas input.value ni innerText ni introduzcas secretos HMAC en frontend.
Al terminar ejecuta report-any audit --ui src --min-coverage 85 y corrige cualquier hallazgo exit 2 o 3.
```
