# Ejemplo `vanilla-html`

Demostración de `<report-any-frame>` sin bundler usando `importmap` nativo, theming mediante las 17 CSS Custom Properties `--ra-*`, instrumentación `data-ra-key`, zona sensible `[data-ra-ignore]` y `ConsoleTransport`.

## Ejecución local

1. Compila los paquetes del monorepo:

```sh
pnpm run build
```

2. Sirve la raíz del repositorio por HTTP (los `importmap` de ESM requieren un servidor local):

```sh
python3 -m http.server 8080
```

3. Abre en tu navegador:

```text
http://127.0.0.1:8080/examples/vanilla-html/
```

## Qué probar

- Pulsa los botones instrumentados con `data-ra-key` y verifica que los breadcrumbs aparezcan en la vista previa JSON sin leer texto ni valores de entrada.
- Pulsa **Simular error** para registrar un error con correo y token; el `DefaultScrubberPlugin` redactará los datos antes de mostrarlos.
- Enfoca un campo dentro de la sección `[data-ra-ignore]` y presiona `Ctrl+Shift+B` (o `Cmd+Shift+B` en macOS): el modal no se abre.
- Pulsa el botón flotante o `Ctrl/Cmd+Shift+B` fuera de `[data-ra-ignore]`, o usa **Abrir frame (imperativo)**.
- Pulsa **Cambiar tema (--ra-*)** para alternar los tokens CSS en tiempo real sin tocar el Shadow DOM.
