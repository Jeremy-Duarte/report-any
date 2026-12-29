# Modelo formal de privacidad de `report-any`

La privacidad en `report-any` es una **invariante dura y fail-closed**. Ninguna configuración de conveniencia puede desactivar la captura `key-only` por defecto ni la doble ejecución de `DefaultScrubberPlugin`.

## 1. Capa 1 — Captura Key-Only (default-deny)

### Propiedades y APIs prohibidas

Los recorders nunca acceden ni leen:
- `.value`, `.defaultValue`, `.valueAsNumber`, `.valueAsDate`, `.checked`, `.selectedOptions`
- `.innerText`, `.textContent`, `.innerHTML`, `.outerHTML`, `.placeholder`, `.title`, `.ariaLabel`, `.dataset`
- `event.data`, `event.key`, `event.code` (salvo la detección del atajo global de `<report-any-frame>`, sin registrar teclas en breadcrumbs)
- `window.getSelection()`, `new FormData(...)`, `clipboardData`

### Algoritmo `resolveTargetKey(el, config)`

1. Si `el.closest("[data-ra-ignore]")` existe: retorna `null` (**drop total sin rastro**).
2. Si `el.closest("[data-ra-key]")` existe y el atributo cumple `SemanticKey` (`^[a-z][a-z0-9._:-]{0,127}$`): retorna `{ target_key, target_source: "data-ra-key" }`.
3. Si el elemento es sensible (`type="password"`, `autocomplete="one-time-code"|"cc-*"|"*-password"`, `[data-ra-sensitive]`) y no tiene `data-ra-key`: retorna `null`.
4. Solo bajo `key_policy: "strict-allowlist"`: evalúa `name` y luego `id` únicamente si coinciden con `allowed_keys` o `allowed_key_prefixes` y cumplen `SemanticKey`.
5. Fallback default-deny:
   - `unkeyed_behavior: "drop"` (default obligatorio): retorna `null`.
   - `unkeyed_behavior: "anonymous-tag"` (opt-in explícito): permitido solo en `button`, `a`, `form`, `dialog`, `summary`. Jamás permitido en `input`, `textarea`, `select` ni `[contenteditable]`.

### Sanitización de rutas y red

- `sanitizeRoute(rawUrl, routePatterns)` elimina `origin`, credenciales `user:pass@`, query string (`?...`) y fragmentos planos (`#anchor`, `#access_token=...`); para rutas hash de SPA (`#/...` o `#!/...`) extrae y parametriza el camino resultante en una `ParameterizedRoute` válida sin `#`. Aplica `route_patterns` declarados y parametriza segmentos no cubiertos (`:uuid`, `:id`, `:hash`, `:token`, `:email`). Si el resultado no cumple `ParameterizedRoute`, retorna `"/:redacted_route"`.
- `NetworkMetaRecorder` registra únicamente `http_method`, `route` sanitizada, `http_status` y `duration_ms`. Nunca lee cabeceras, cookies, query strings ni cuerpos de request/response.

## 2. Capa 2 — Doble `DefaultScrubberPlugin` v`1.0.0` (fail-closed)

Se ejecuta obligatoriamente en **dos momentos**:
1. **Pre-storage:** antes de insertar en `RingBuffer` o `OfflineQueue`.
2. **Pre-transport:** inmediatamente antes de llamar a `TransportAdapter.send()`, cubriendo `metadata` custom, `user_note` y reportes rehidratados desde storage.

Si el scrubber lanza un error o devuelve un `ScrubResult` malformado, `runScrubbersFailClosed()` lanza `ScrubberFailureError` y aborta la operación. Jamás se persiste ni se envía un reporte sin sanitizar.

### Las 10 reglas built-in

| ID de regla | Patrón / heurística | Acción |
| --- | --- | --- |
| `local_salt_leak` | Comparación en memoria contra secretos/salt local activo y claves prohibidas `salt`/`local_salt` | Reemplaza por `[REDACTED:salt]` o elimina la clave |
| `jwt` | `eyJ... . eyJ... . ...` | Reemplaza por `[REDACTED:jwt]` |
| `bearer` | `Bearer <token>` | Reemplaza por `Bearer [REDACTED:token]` |
| `pan` | 13–19 dígitos con separadores opcionales; validación **Luhn** activa por defecto (modo estricto opcional sin Luhn) | Reemplaza por `[REDACTED:pan]` |
| `email` | Dirección de correo electrónico RFC-like | Reemplaza por `[REDACTED:email]` |
| `secret_kv` | Pares `password/secret/token/api_key/cvv/pin/authorization` + `[:=]` + valor, más eliminación de claves en `ForbiddenKeyPattern` | Reemplaza por `[REDACTED:secret]` o elimina la clave |
| `query_param` | Subcadenas `?a=b` incrustadas | Reemplaza por `[REDACTED:query]` |
| `phone` | 7–15 dígitos con guardas que preservan semver, fechas ISO y UUIDs | Reemplaza por `[REDACTED:phone]` |
| `currency_amount` | Símbolos/códigos monetarios (`$`, `€`, `£`, `S/`, `USD`, `PEN`, `EUR`, `MXN`, `COP`, `ARS`, `BRL`, `CLP`) y claves monetarias (`amount`, `price`, `total`, `subtotal`, `tax`, `discount`, `balance`, `salary`) | Reemplaza por `[REDACTED:amount]` o elimina la clave |
| `os_user_path` | `/home/<user>`, `/Users/<user>`, `C:\Users\<user>` | Reemplaza por `[REDACTED:user_path]` |

Recorrido seguro: `WeakSet` anti-referencias circulares (`circular_ref`) y límite `max_depth: 6` (`max_depth`). Los conteos e IDs de reglas se acumulan en `privacy.redaction_count` y `privacy.redacted_rules`, nunca los valores redactados.

### Bloqueo de claves prohibidas (`ForbiddenKeyPattern`)

`normalizeKeyForForbiddenCheck()` elimina `_` y `-` y convierte a minúsculas, bloqueando variantes `snake_case`, `camelCase` y `kebab-case` de `value`, `innerText`, `textContent`, `password`, `pin`, `cvv`, `token`, `secret`, `api_key`, `salt`, `local_salt`, `raw_user_id`, `authorization`, `cookie`, `query`, `search`, `body`, `payload`, `headers`, `amount`, `price`, `total`, `email`, `phone`, `pan`, `card_number`, `ssn`, `dni`, `ruc`, entre otras.

## 3. Capa 3 — Firma HMAC-SHA256 opcional y anti-replay

### Cabeceras de `HttpWebhookTransport`

- `Content-Type: application/json; charset=utf-8`
- `X-Report-Any-Schema: 1.0`
- `X-Report-Any-Id: <report_id>`
- `X-Report-Any-Naming: snake_case | camelCase`
- `X-Report-Any-Timestamp: <unix_seconds>`
- `X-Report-Any-Key-Id: <key_id>` (opcional)
- `X-Report-Any-Signature: v1=<hex_lowercase>` (cuando `hmac` está configurado)

### String canónico

```text
canonical = `${timestamp}.${report_id}.${rawUtf8JsonBody}`
signature = "v1=" + hexLower(HMAC-SHA256(secretBytes, utf8(canonical)))
```

Recomendaciones para el receptor:
1. Verificar ventana temporal anti-replay (por ejemplo `|nowSec - timestamp| <= 300`).
2. Seleccionar el secreto por `X-Report-Any-Key-Id` y recalcular HMAC sobre el body crudo recibido.
3. Comparar en tiempo constante (`timingSafeEqualHex` o `crypto.timingSafeEqual`).
4. Deduplicar por `X-Report-Any-Id`.

### Reglas operativas para secretos HMAC

- Nunca incrustar secretos HMAC permanentes en bundles frontend públicos.
- En `report-any send`, el secreto se lee **exclusivamente** desde variable de entorno (`--hmac-secret-env <VAR>`). El CLI rechaza explícitamente `--hmac-secret` en texto plano con exit `1`.

## 4. Seudonimización determinística con salt local

Permite correlacionar fallos repetidos sin exponer identidades reales:

```text
input  = `ra-pseudo:v1:${namespace}:${rawId.trim()}`
digest = hexLower(HMAC-SHA256(localSaltBytes, utf8(input)))
token  = `${prefix}_${digest.slice(0, 12)}`
```

| Namespace | Prefijo | Ejemplo |
| --- | --- | --- |
| `user` | `usr_` | `usr_9a3f1c0e4b21` |
| `tenant` | `tnt_` | `tnt_44b2c910a8e1` |
| `entity` | `ent_` | `ent_7f12aa09c3d4` |
| `device` | `dev_` | `dev_1c88b03e9f2a` |

- **Entropía:** 32 bytes CSPRNG (`crypto.getRandomValues`).
- **Rotación:** `90` días por defecto (`rotation_interval_days: 90`), configurable a `"session"` o manual mediante `reporter.rotatePseudonymSalt()`.
- **Época pública:** `subject.salt_epoch` (ej. `"2026-Q4"`) indica la ventana de rotación sin revelar el salt.
- **Almacenamiento aislado:** `LocalStorageSaltAdapter` usa `__report_any_salt_v1__`, separado de la cola `__report_any_queue_v1__`. En desktop/Node puede inyectarse un adaptador sobre keystore del SO o archivo con permisos `0600`.
- **Invariante:** los IDs crudos se descartan inmediatamente tras derivar los tokens y `local_salt_leak` vigila en memoria que el salt jamás aparezca en el payload.

## 5. `state_flags` y `user_note`

- **`state_flags`:** solo acepta flags base (`offline`, `profile`, `low_ram`, `app_version`) y flags custom registrados en `state_flags.allowed_flags` con regla `boolean`, `enum` o `semver`. Cualquier flag no registrada o con clave prohibida se descarta.
- **`user_note`:** prohibida en `privacy.mode: "key-only"` (tanto en esquema como en `Reporter` y en el DOM de `<report-any-frame>`). Solo permitida bajo opt-in explícito `key-only-sanitized-note` (y atributo `allow-sanitized-note` en `<report-any-frame>`), con máximo `500` caracteres, aviso anti-PII y doble scrubbing.

## 6. Garantías adicionales en CLI y MCP

- `report-any audit` detecta claves prohibidas, fugas detectadas en seco por `DefaultScrubberPlugin`, claves `data-ra-key` inválidas e interpolaciones dinámicas inseguras (`unsafe-dynamic-ra-key`).
- `report-any mcp` es estrictamente **read-only**: cero escrituras a disco, cero red saliente, confinamiento con `fs.realpath` contra path traversal y symlinks escapados, y re-scrubbing en memoria en cada lectura de reporte.
