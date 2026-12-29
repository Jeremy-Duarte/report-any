# Ejemplo `custom-transport-sidecar`

Patron desacoplado de integracion para un transporte custom como `PosSidecarTransport` (`project-pos`, Spec #7) envuelto en `OfflineStorageTransport`.

- `report-any` no importa ni conoce `project-pos`.
- En este demo headless se usa `MemoryStorageAdapter`; en un WebView Tauri/Electron se sustituye por `IndexedDbStorageAdapter({ dbName: "pos-report-queue" })`.
- El sidecar responde `{ ticket_id, ticket_url }` y el transporte lo convierte en `ticket_ref` con `provider: "control-room"`.

## Ejecucion

```sh
pnpm run build
node examples/custom-transport-sidecar/pos-sidecar-transport.mjs
```
