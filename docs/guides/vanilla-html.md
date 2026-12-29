# Guía de integración para Vanilla HTML

`@report-any/frame/register` registra `<report-any-frame>` sin necesidad de bundler ni framework. Consulta el demo funcional completo en [examples/vanilla-html/](../../examples/vanilla-html/).

## 1. Marcado HTML e `importmap` (sin bundler)

Cuando sirves archivos ESM directamente en el navegador sin bundler, el bloque `<script type="importmap">` es **obligatorio** antes del `<script type="module">` para resolver los especificadores `@report-any/core`, `@report-any/frame` y `@report-any/frame/register`.

```html
<!doctype html>
<html lang="es">
  <head>
    <meta charset="utf-8" />
    <title>Demo report-any</title>
    <script type="importmap">
      {
        "imports": {
          "@report-any/core": "./node_modules/@report-any/core/dist/src/index.js",
          "@report-any/frame": "./node_modules/@report-any/frame/dist/src/index.js",
          "@report-any/frame/register": "./node_modules/@report-any/frame/dist/src/register.js"
        }
      }
    </script>
  </head>
  <body>
    <form data-ra-key="checkout.form">
      <input type="text" data-ra-key="checkout.card_holder_field" autocomplete="off" />
      <input type="password" data-ra-ignore autocomplete="current-password" />
      <button type="submit" data-ra-key="checkout.pay_submit">Pagar</button>
    </form>

    <report-any-frame id="ra-frame" locale="es"></report-any-frame>
    <script type="module" src="./demo.mjs"></script>
  </body>
</html>
```

> **Advertencia de CSP (`script-src 'self'`):** un `<script type="importmap">` inline se bloquea bajo una política estricta `script-src 'self'`. Para usar importmap en producción con CSP estricto debes autorizarlo explícitamente con `'nonce-<valor>'` o un hash `'sha256-<digest>'` (o servir las rutas desde un bundler / imports relativos directos sin importmap inline).

## 2. Script ESM (`demo.mjs`)

```js
import {
  ConsoleTransport,
  DomKeyOnlyRecorder,
  ErrorRecorder,
  createReporter,
} from "@report-any/core";
import "@report-any/frame/register";

const reporter = createReporter({
  app: { name: "vanilla-html-demo", version: "0.1.0", platform: "web" },
  privacy: {
    mode: "key-only",
    key_policy: "data-attr-only",
    unkeyed_behavior: "drop",
  },
  recorders: [new DomKeyOnlyRecorder(), new ErrorRecorder()],
  transport: new ConsoleTransport({ pretty: true }),
});

reporter.start();

const frame = document.getElementById("ra-frame");
frame.reporter = reporter;
frame.categories = [
  { key: "checkout.payment_failed", label: "Fallo de pago" },
  { key: "ui.layout_broken", label: "Problema visual" },
];
```

## 3. Verificación de privacidad

- Abre el modal con el botón flotante o `Ctrl+Shift+B` (`Cmd+Shift+B` en macOS).
- Confirma que en modo `key-only` no existen `<input>` ni `<textarea>` en el Shadow DOM y que la vista previa JSON solo contiene claves semánticas (`target_key`) y metadatos sanitizados.
- Ejecuta `report-any audit --ui examples/vanilla-html --min-coverage 80`.
