# Guía: auditoría en CI, `export-test` y auto-replay

`@report-any/cli` permite validar privacidad y cobertura `data-ra-key` en CI, exportar tests reproducibles sin PII para Playwright o Cypress y ejecutar auto-replay con Node 26 Active LTS (`WebSocket` nativo).

## 1. Auditoría de privacidad y cobertura UI (`report-any audit`)

```sh
report-any audit \
  --reports ./fixtures/reports \
  --exclude '*.meta.json' \
  --ui ./src \
  --allowlist ./report-any.allowlist.json \
  --min-coverage 85 \
  --format sarif > report-any.sarif
```

Por defecto, `report-any audit --reports <dir>` valida de forma fail-closed **todo** archivo `*.json` del directorio (y emite una pista `non-report-json-hint` cuando un JSON carece de `schema_version`/`report_id`). Usa `--exclude <glob>` (opt-in y repetible, ej. `--exclude '*.meta.json' --exclude 'aux/*.json'`) únicamente para omitir archivos auxiliares conocidos.

### Códigos de salida exactos

| Exit code | Significado |
| --- | --- |
| `0` | Sin violaciones de privacidad/esquema y cobertura `>= --min-coverage` |
| `1` | Error de uso, argumentos inválidos o IO |
| `2` | Violación de privacidad, error de esquema o `data-ra-key` dinámica/inválida |
| `3` | Cobertura UI inferior a `--min-coverage` (o warnings con `--fail-on-warning`), sin violación de privacidad |

### Qué detecta

- **Reportes/fixtures JSON:** claves prohibidas (`ForbiddenKeyPattern`), errores de `schema/report.v1.json` y redacciones adicionales en una pasada en seco de `DefaultScrubberPlugin` (sin imprimir secretos crudos).
- **Plantillas UI (`.html`, `.svelte`, `.jsx`, `.tsx`, `.vue`):** elementos interactivos (`<button>`, `<a>`, `<input>`, `<textarea>`, `<select>`, `<form>`, `[role="button"]`, `onClick`/`on:click`/`@click`) sin `data-ra-key` ni `data-ra-ignore` (y fuera de `allowlist`), claves inválidas según `SemanticKey` e interpolaciones dinámicas inseguras (`unsafe-dynamic-ra-key`).

### Integración mínima en GitHub Actions

```yaml
- name: Auditar privacidad y cobertura report-any
  run: pnpm exec report-any audit --reports schema/examples/valid-full.v1.json --ui src --min-coverage 85 --format human
```

## 2. Exportación de tests (`report-any export-test`)

```sh
report-any export-test report.json \
  --framework playwright \
  --base-url http://127.0.0.1:4173 \
  --route-params orderId=42 \
  --fixtures '{"checkout.card_holder_field":"QA User"}' \
  --mode regression \
  --strict-locators \
  --out tests/repro-order.spec.ts
```

- **Prioridad determinista de locators:**
  1. `target_source: "data-ra-key"` → `[data-ra-key="<k>"]`
  2. `target_source: "name"` → `[name="<k>"]`
  3. `target_source: "id"` → `#<cssEscape(k)>`
  4. `anonymous` o ausente → comentario `TODO` (o exit `1` con `--strict-locators`)
- **Fixtures sintéticos sin PII:** `input.interacted` usa placeholders determinísticos (`qa+user@example.invalid`, `0000000000`, `sample-query`, `fixture-<hash6>`), sobreescribibles con `--fixtures`.
- **Trazabilidad:** incluye `report_id`, `error_fingerprint` y `ticket_ref.id` en la cabecera del archivo generado.

## 3. Auto-replay (`report-any replay`)

```sh
# Dry-run (default, 0 deps): compila y valida pasos, rutas y locators
report-any replay report.json --base-url http://127.0.0.1:4173 --driver dry-run

# CDP (0 deps, fetch + WebSocket nativo de Node 26)
report-any replay report.json \
  --base-url http://127.0.0.1:4173 \
  --driver cdp \
  --cdp-url http://127.0.0.1:9222 \
  --expect-error

# Playwright (delega al runner ya instalado por el proyecto consumidor)
report-any replay report.json \
  --base-url http://127.0.0.1:4173 \
  --driver playwright
```

Con `--expect-error`, el driver CDP devuelve exit `0` únicamente cuando reproduce una excepción cuyo `error_fingerprint` coincide con el del reporte original.
