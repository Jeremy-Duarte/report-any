# Configuración del servidor MCP local read-only (`report-any mcp`)

`report-any mcp` implementa un servidor **Model Context Protocol (MCP)** sobre `stdio` con mensajes **JSON-RPC 2.0 delimitados por línea (NDJSON)** y **0 dependencias de runtime**. `stdout` emite exclusivamente tramas JSON-RPC; los diagnósticos van a `stderr`.

## 1. Configuración para clientes MCP

```json
{
  "mcpServers": {
    "report-any": {
      "command": "report-any",
      "args": [
        "mcp",
        "--reports-dir",
        "/ruta/absoluta/a/reportes",
        "--project-dir",
        "/ruta/absoluta/al/proyecto"
      ]
    }
  }
}
```

También puede invocarse desde el bundle standalone sin `node_modules`:

```json
{
  "mcpServers": {
    "report-any": {
      "command": "node",
      "args": [
        "/ruta/a/packages/cli/dist/src/bin.js",
        "mcp",
        "--reports-dir",
        "/ruta/absoluta/a/reportes",
        "--project-dir",
        "/ruta/absoluta/al/proyecto"
      ]
    }
  }
}
```

## 2. Garantías de seguridad (estrictamente read-only)

- **Cero escrituras a disco:** ninguna tool ni resource crea, modifica ni borra archivos.
- **Cero red saliente:** el servidor nunca invoca `fetch`, `http`, `https` ni `WebSocket`.
- **Confinamiento estricto con `path.resolve` + `fs.realpath`:** bloquea `../`, `%2e%2e`, rutas absolutas y symlinks que apunten fuera de `--reports-dir` o `--project-dir` (retorna error JSON-RPC `-32602`).
- **Normalización y re-scrubbing en memoria:** cada lectura de reporte aplica `normalizeReportKeys()` y `DefaultScrubberPlugin` v`1.0.0` antes de responder, evitando exponer fugas residuales incluso sobre fixtures sucios.

## 3. Métodos protocolares soportados

- `initialize`
- `notifications/initialized`
- `ping`
- `tools/list`
- `tools/call`
- `resources/list`
- `resources/templates/list`
- `resources/read`

## 4. Catálogo de 9 tools read-only

| Tool | Inputs principales | Salida |
| --- | --- | --- |
| `detect_project_stack` | `{ subpath? }` | Stack detectado, gestor de paquetes, framework UI y evidencia |
| `list_reports` | `{ limit?, category?, fingerprint? }` | Lista de reportes con metadatos seguros (`report_id`, `category`, `error_fingerprint`, `ticket_ref`) |
| `inspect_report` | `{ filename, naming_convention? }` | Reporte normalizado, validado y re-scrubbeado + hallazgos y `state_flags` |
| `build_repro_steps` | `{ filename }` | Pasos legibles de reproducción derivados de `breadcrumbs` y `route` |
| `build_replay_plan` | `{ filename, base_url, route_params?, fixtures? }` | Plan JSON determinístico con locators y fixtures sintéticos |
| `export_test_snippet` | `{ filename, framework: "playwright" \| "cypress", base_url, route_params?, fixtures?, mode?, strict_locators? }` | Código fuente del test como texto (sin escribir a disco) |
| `audit_privacy_and_coverage` | `{ reports_subpath?, ui_subpath?, min_coverage?, exclude_patterns? }` | Hallazgos de privacidad + cobertura `data-ra-key` (por defecto fail-closed sobre todo `*.json`; `exclude_patterns` es opt-in, ej. `["*.meta.json"]`) |
| `validate_report_payload` | `{ payload, naming_convention? }` | Resultado de normalización + validación contra `schema/report.v1.json` y scrubber |
| `generate_integration_snippet` | `{ stack, privacy_mode?, naming_convention?, with_sidecar_example? }` | Snippets seguros Key-Only adaptados al stack |

## 5. Catálogo de 6 resources read-only

| URI | Contenido |
| --- | --- |
| `report-any://schema/report.v1.json` | JSON Schema Draft 2020-12 completo en `snake_case` y anotado |
| `report-any://docs/privacy-model` | Modelo formal de privacidad en 3 capas y seudonimización |
| `report-any://docs/integration-guide` | Guía resumida multi-stack embebida |
| `report-any://docs/llms.txt` | Índice compacto para contexto IA |
| `report-any://docs/ai-playbooks` | Playbooks de integración y triage/replay |
| `report-any://reports/{filename}` | Reporte específico validado y re-scrubbeado dentro de `--reports-dir` |
