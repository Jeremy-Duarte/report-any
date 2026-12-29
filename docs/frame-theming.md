# Personalización visual y UX de `@report-any/frame`

`<report-any-frame>` está encapsulado en Shadow DOM (`mode: "open"`) y expone tokens CSS (`--ra-*`), partes estilables (`::part()`), slots nombrados e i18n sin dependencias externas.

## 1. Tokens CSS (`--ra-*`)

| Token | Valor por defecto | Uso |
| --- | --- | --- |
| `--ra-z-index` | `9999` | Capa del botón flotante y diálogo |
| `--ra-bg` | `#ffffff` | Fondo del diálogo modal |
| `--ra-surface` | `#f4f6f8` | Fondo de vista previa JSON y paneles |
| `--ra-text` | `#111827` | Texto principal |
| `--ra-text-muted` | `#4b5563` | Textos secundarios y avisos |
| `--ra-border` | `#d1d5db` | Bordes de controles y tarjetas |
| `--ra-accent` | `#2563eb` | Color principal de acción y foco |
| `--ra-accent-text` | `#ffffff` | Texto sobre `--ra-accent` |
| `--ra-danger` | `#dc2626` | Alertas anti-PII y estado de error |
| `--ra-warning` | `#d97706` | Estado en cola local pendiente de envío |
| `--ra-success` | `#16a34a` | Confirmación de envío y `ticket_ref` |
| `--ra-radius` | `12px` | Radio de borde del modal |
| `--ra-shadow` | `0 18px 40px rgba(0, 0, 0, 0.18)` | Sombra del diálogo y trigger |
| `--ra-font-family` | `system-ui, -apple-system, sans-serif` | Tipografía base |
| `--ra-mono-font` | `ui-monospace, SFMono-Regular, monospace` | Vista previa del JSON sanitizado |
| `--ra-modal-width` | `460px` | Ancho máximo del panel |
| `--ra-trigger-bottom` | `20px` | Distancia inferior del disparador flotante |
| `--ra-trigger-right` | `20px` | Distancia derecha del disparador flotante |

### Ejemplo de tema oscuro

```css
report-any-frame[data-theme="dark"] {
  --ra-bg: #111827;
  --ra-surface: #1f2937;
  --ra-text: #f9fafb;
  --ra-text-muted: #9ca3af;
  --ra-border: #374151;
  --ra-accent: #3b82f6;
  --ra-accent-text: #ffffff;
  --ra-danger: #f87171;
  --ra-success: #4ade80;
}
```

## 2. Partes estilables (`::part()`)

El componente expone exactamente **9 partes**:

- `trigger` — botón flotante disparador.
- `backdrop` — velo de fondo del modal.
- `dialog` — contenedor del diálogo (`role="dialog"`).
- `header` — cabecera del modal.
- `body` — cuerpo desplazable con selector, nota opt-in y preview.
- `preview` — bloque `<pre>` con JSON sanitizado de solo lectura.
- `footer` — pie de acciones.
- `submit-button` — botón de envío.
- `cancel-button` — botón de cierre/cancelación.

```css
report-any-frame::part(trigger) {
  border-radius: 10px;
}

report-any-frame::part(dialog) {
  border-width: 2px;
}
```

## 3. Slots nombrados

El componente expone **4 slots**:

| Slot | Contenido por defecto |
| --- | --- |
| `trigger` | Texto localizado del botón flotante |
| `header` | Título `<h2>` del diálogo |
| `notice` | Aviso de privacidad `key-only` |
| `footer` | Área complementaria del pie (junto a acciones) |

```html
<report-any-frame id="ra-frame">
  <span slot="trigger">Soporte técnico</span>
  <h2 slot="header">Enviar diagnóstico seguro</h2>
  <p slot="notice">Solo se adjuntan claves semánticas sanitizadas.</p>
</report-any-frame>
```

## 4. Internacionalización (`i18n`)

- Locales built-in: `"es"` (default) y `"en"`.
- Atributo HTML: `locale="es"` o `locale="en"`.
- Overrides parciales mediante la propiedad JS `frame.messages` (`Partial<FrameMessages>`).

## 5. Atajos, accesibilidad y eventos

- **Atajo global:** `shortcut="Mod+Shift+B"` por defecto (`Ctrl+Shift+B` en Linux/Windows, `Cmd+Shift+B` en macOS). Usa `shortcut="none"` para desactivarlo. Se ignora automáticamente cuando el foco está dentro de `[data-ra-ignore]`.
- **Botón flotante:** `show-trigger="true|false"` (default `true`).
- **API imperativa:** `frame.open(defaultCategory?)`, `frame.close()`, `frame.toggle(defaultCategory?)`.
- **Accesibilidad:** `role="dialog"`, `aria-modal="true"`, `aria-labelledby`, focus trap con `Tab`/`Shift+Tab`, cierre con `Escape` y restauración de foco al elemento previo.
- **Eventos (`CustomEvent`, `bubbles: true`, `composed: true`):** `ra:open`, `ra:close`, `ra:submitted` (con `report_id` y `ticket_ref` opcional cuando `ok === true`), `ra:queued` (con `report_id`, `ok: false`, `queued: true`, `retryable` y `error_message` opcional cuando se guarda en cola local), `ra:error`.

## 6. UX estricta de privacidad

- **Default (`key-only`):** cero `<input>` y cero `<textarea>` dentro del Shadow DOM. Solo selector cerrado de categorías semánticas y vista previa JSON sanitizada.
- **Opt-in doble (`key-only-sanitized-note` + `allow-sanitized-note`):** requiere activar explícitamente `privacy.mode: "key-only-sanitized-note"` en el `Reporter` **y** el atributo `allow-sanitized-note` en `<report-any-frame>`. Limita el texto a `500` caracteres, muestra aviso anti-PII y ejecuta `DefaultScrubberPlugin` en vivo mostrando contador de redacciones antes de enviar.
- **Enlaces `ticket_ref`:** solo se renderizan como `<a>` cuando `url` es `https://` limpio sin credenciales, query string ni fragmento.
