# Guía de integración para Electron y Tauri v2

Ambos runtimes de escritorio ejecutan `@report-any/core` y `@report-any/frame` sin dependencias adicionales y permiten proteger la firma HMAC y el salt local fuera del renderer público.

## 1. Electron (arquitectura de 3 procesos)

Configura siempre `BrowserWindow` con aislamiento estricto:

```ts
const win = new BrowserWindow({
  webPreferences: {
    sandbox: true,
    contextIsolation: true,
    nodeIntegration: false,
    preload: path.join(__dirname, "preload.js"),
  },
});
```

### Proceso renderer (`app.platform: "electron"`, `environment.runtime: "electron"`)

- Configura explícitamente `app.platform: "electron"` y `environment: { runtime: "electron" }`, ya que en el renderer existe `window`/`document` y la autodetección marcaría `"browser"`.
- Usa `DomKeyOnlyRecorder`, `NavigationRecorder`, `ErrorRecorder`, `<report-any-frame>` y un `TransportAdapter` ligero que serialice con `serializeReport` y envíe el payload por `window.reportAnyBridge.submit(payload)`.
- Nunca expongas secretos HMAC al renderer ni actives `nodeIntegration: true`.

### Proceso preload (`preload.js`)

Expón únicamente un contrato IPC acotado vía `contextBridge.exposeInMainWorld`:

```js
const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("reportAnyBridge", {
  submit: (payload) => ipcRenderer.invoke("report-any:submit", payload),
});
```

### Proceso main (re-scrubbing fail-closed y envío HMAC)

- Revalida y re-scrubbea **siempre** el payload recibido por IPC antes de persistir o transmitir, en modo fail-closed (`DefaultScrubberPlugin` + `validateReport`).
- Lee el secreto HMAC exclusivamente desde el keychain del SO (`safeStorage`) o variable de entorno y envía con `HttpWebhookTransport`.
- Compatibilidad de módulos en main: puedes usar `await import("@report-any/core")` desde cualquier proyecto ESM/CJS o `require("@report-any/core")` síncrono bajo Node 26+ (gracias al soporte de `require(esm)` y a la entrada `"default"` en `exports`).

```js
const { ipcMain } = require("electron");

ipcMain.handle("report-any:submit", async (_event, rawPayload) => {
  // Compatible también con const core = require("@report-any/core") en Node 26+
  const { DefaultScrubberPlugin, HttpWebhookTransport, validateReport } =
    await import("@report-any/core");

  const scrubbed = new DefaultScrubberPlugin().scrub(rawPayload);
  const validation = validateReport(scrubbed.value);
  if (!validation.valid) {
    return { ok: false, retryable: false, error_message: "Invalid report payload" };
  }

  const transport = new HttpWebhookTransport({
    endpoint: process.env.REPORT_ANY_ENDPOINT,
    hmac: { secret: process.env.REPORT_ANY_HMAC_SECRET },
  });

  return transport.send(scrubbed.value, {
    idempotency_key: scrubbed.value.report_id,
    attempt: 1,
  });
});
```

### Bundler vs `importmap` bajo `file://` y CSP en Electron

- Cuando cargas la UI desde `file://` con `script-src 'self'`, un `<script type="importmap">` inline se bloquea (y la resolución de `node_modules` desde `file://` es frágil). Usa un **bundler** (Vite/esbuild/electron-vite) o un protocolo custom privilegiado (`app://`) registrado con `protocol.handle`.
- **`style-src`:** `<report-any-frame>` inyecta estilos internos dentro de su Shadow DOM; si usas CSP estricto en `style-src`, incluye `'unsafe-inline'` para estilos o gestiona la política de acuerdo al entorno.
- **`connect-src`:** al canalizar el envío por IPC hacia el main process, puedes mantener `connect-src 'none'` o `'self'` cerrado en el renderer.

## 2. Tauri v2

- En el **WebView**: configura explícitamente `app.platform: "tauri"` y `environment: { runtime: "tauri" }`, `IndexedDbStorageAdapter` para la cola offline persistente (`OfflineStorageTransport`) y un `TransportAdapter` custom hacia tu comando IPC o sidecar HTTP local.
- Para el **salt local de seudonimización**: implementa `SaltStorageAdapter` delegando en un comando Tauri respaldado por archivo local con permisos `0600` o keyring del SO, manteniendo la rotación de `90` días (o `"session"`).
- Si el backend es un sidecar HTTP local (`127.0.0.1`), sigue el patrón desacoplado de [docs/guides/custom-transport-sidecar.md](custom-transport-sidecar.md) para devolver `ticket_ref`.
- **CSP en Tauri (`tauri.conf.json`):** contempla `style-src 'self' 'unsafe-inline'` para el Shadow DOM de `<report-any-frame>` y limita `connect-src` estrictamente a `'self'` o al puerto loopback del sidecar (ej. `http://127.0.0.1:47120`) si no usas IPC.

### Plantilla mínima Rust `#[tauri::command]` (validación `snake_case` y anti-SSRF loopback)

Valida la forma canónica `snake_case` del payload y restringe cualquier reenvío HTTP local únicamente a hosts loopback (`127.0.0.1`, `localhost`, `[::1]`):

```rust
use serde_json::Value;
use tauri::command;
use url::Url;

fn validate_loopback_url(raw: &str) -> Result<Url, String> {
    let parsed = Url::parse(raw).map_err(|e| format!("URL invalida: {e}"))?;
    if parsed.scheme() != "http" && parsed.scheme() != "https" {
        return Err("Solo se permite http o https hacia loopback".into());
    }
    match parsed.host_str() {
        Some("127.0.0.1") | Some("localhost") | Some("[::1]") | Some("::1") => Ok(parsed),
        _ => Err("Host rechazado: solo se permiten direcciones loopback (anti-SSRF)".into()),
    }
}

fn validate_report_snake_case(payload: &Value) -> Result<(), String> {
    let obj = payload.as_object().ok_or("El reporte debe ser un objeto JSON")?;
    if obj.get("schema_version").and_then(Value::as_str) != Some("1.0") {
        return Err("schema_version debe ser \"1.0\"".into());
    }
    for key in ["report_id", "category", "created_at"] {
        if obj.get(key).and_then(Value::as_str).filter(|s| !s.is_empty()).is_none() {
            return Err(format!("Falta campo requerido snake_case: {key}"));
        }
    }
    let privacy_mode = obj
        .get("privacy")
        .and_then(|p| p.get("mode"))
        .and_then(Value::as_str);
    if !matches!(privacy_mode, Some("key-only") | Some("key-only-sanitized-note")) {
        return Err("privacy.mode invalido".into());
    }
    Ok(())
}

#[command]
pub async fn submit_report(sidecar_url: String, payload: Value) -> Result<String, String> {
    let target = validate_loopback_url(&sidecar_url)?;
    validate_report_snake_case(&payload)?;
    // Reenvia payload sanitizado hacia target usando tu cliente HTTP local (p. ej. reqwest)
    // sin exponer el secreto HMAC ni el salt local al WebView.
    Ok(format!("validated:{}", target))
}
```

## 3. Reglas de seguridad compartidas

- Mantén `privacy.mode: "key-only"` por defecto.
- Verifica que el salt local y los IDs crudos nunca viajen por IPC hacia reportes, headers ni logs.
- Valida los templates de UI en CI con `report-any audit --ui src --min-coverage 85`.
