# Guía de integración para Electron y Tauri v2

Ambos runtimes de escritorio ejecutan `@report-any/core` y `@report-any/frame` sin dependencias adicionales y permiten proteger la firma HMAC y el salt local fuera del renderer público.

## 1. Electron (`contextIsolation: true`, `nodeIntegration: false`)

- En el **renderer**: usa `DomKeyOnlyRecorder`, `ErrorRecorder`, `<report-any-frame>` y un `TransportAdapter` ligero que envíe el reporte ya sanitizado (`serializeReport`) hacia `window.reportAnyBridge.submit(payload)`.
- En el **preload**: expón únicamente el método IPC acotado vía `contextBridge.exposeInMainWorld`.
- En el **main process**: lee el secreto HMAC desde el keychain del SO o variable de entorno y envía usando `HttpWebhookTransport` (con `platform: "electron"`).
- Nunca expongas secretos HMAC al renderer ni actives `nodeIntegration: true`.

## 2. Tauri v2

- En el **WebView**: configura `app.platform: "tauri"`, `IndexedDbStorageAdapter` para cola offline persistente (`OfflineStorageTransport`) y un `TransportAdapter` custom hacia tu sidecar local o comando IPC.
- Para el **salt local de seudonimización**: implementa `SaltStorageAdapter` delegando en un comando Tauri respaldado por archivo local con permisos `0600` o keyring del SO, manteniendo la rotación de `90` días (o `"session"`).
- Si el backend es un sidecar HTTP local (`127.0.0.1`), sigue el patrón desacoplado de [docs/guides/custom-transport-sidecar.md](custom-transport-sidecar.md) para devolver `ticket_ref`.

## 3. Reglas de seguridad compartidas

- Mantén `privacy.mode: "key-only"` por defecto.
- Verifica que el salt local y los IDs crudos nunca viajen por IPC hacia reportes, headers ni logs.
- Valida los templates de UI en CI con `report-any audit --ui src --min-coverage 85`.
