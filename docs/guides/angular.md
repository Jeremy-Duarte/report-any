# Guía de integración para Angular

En Angular basta con declarar `CUSTOM_ELEMENTS_SCHEMA` en el componente standalone o módulo que renderiza `<report-any-frame>`.

## 1. Instalación

```sh
pnpm add @report-any/core @report-any/frame
```

> **Compatibilidad browser/SSR:** `@report-any/core` ya no importa `node:crypto` (usa Web Crypto API con fallback puro en TypeScript), por lo que el build de Angular **no requiere** `externalDependencies` ni polyfills de Node.

## 2. Inicializar `Reporter` (con guard SSR)

Crea `src/app/report-any.ts` usando un guard SSR para compatibilidad con `@angular/ssr`:

```ts
import {
  DomKeyOnlyRecorder,
  ErrorRecorder,
  HttpWebhookTransport,
  LocalStorageSaltAdapter,
  MemorySaltAdapter,
  MemoryStorageAdapter,
  NavigationRecorder,
  OfflineStorageTransport,
  createReporter,
} from "@report-any/core";

const saltStorage =
  typeof globalThis.localStorage !== "undefined"
    ? new LocalStorageSaltAdapter()
    : new MemorySaltAdapter();

export const reporter = createReporter({
  app: { name: "angular-app", version: "1.0.0", platform: "web" },
  serialization: { naming_convention: "snake_case", transform_custom_keys: false },
  privacy: {
    mode: "key-only",
    key_policy: "data-attr-only",
    unkeyed_behavior: "drop",
    pseudonymization: {
      enabled: true,
      salt_storage: saltStorage,
    },
  },
  recorders: [new DomKeyOnlyRecorder(), new NavigationRecorder(), new ErrorRecorder()],
  transport: new OfflineStorageTransport({
    inner: new HttpWebhookTransport({ endpoint: "/api/reports" }),
    storage: new MemoryStorageAdapter(),
  }),
});
```

## 3. Componente standalone

```ts
import { AfterViewInit, CUSTOM_ELEMENTS_SCHEMA, Component, ElementRef, OnDestroy, ViewChild } from "@angular/core";
import "@report-any/frame/register";
import type { ReportAnyFrameElement } from "@report-any/frame";
import { reporter } from "./report-any";

@Component({
  selector: "app-support-frame",
  standalone: true,
  schemas: [CUSTOM_ELEMENTS_SCHEMA],
  template: `
    <button type="button" data-ra-key="orders.submit_btn">Enviar pedido</button>
    <report-any-frame #raFrame locale="es"></report-any-frame>
  `,
})
export class SupportFrameComponent implements AfterViewInit, OnDestroy {
  @ViewChild("raFrame", { static: true })
  private readonly frameRef!: ElementRef<ReportAnyFrameElement>;

  ngAfterViewInit(): void {
    reporter.start();
    const el = this.frameRef.nativeElement;
    el.reporter = reporter;
    el.categories = [
      { key: "orders.save_failed", label: "Error al guardar pedido" },
      { key: "ui.freeze", label: "Pantalla bloqueada" },
    ];
  }

  ngOnDestroy(): void {
    reporter.stop();
  }
}
```

## 4. Checklist `data-ra-key` en plantillas Angular

- Aplica `data-ra-key` estático a botones, enlaces, formularios e inputs relevantes.
- Nunca enlaces datos personales o valores de usuario en `data-ra-key` (ej. evita `data-ra-key="row-{{user.email}}"`).
- Marca inputs sensibles sin necesidad de trazabilidad con `data-ra-ignore`.
- `report-any audit --ui src --min-coverage 85` escanea tanto archivos `.html` como templates inline en `@Component({ template: ... })` dentro de `.ts`.
