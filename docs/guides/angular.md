# Guía de integración para Angular

En Angular basta con declarar `CUSTOM_ELEMENTS_SCHEMA` en el componente standalone o módulo que renderiza `<report-any-frame>`.

## 1. Instalación

```sh
pnpm add @report-any/core @report-any/frame
```

## 2. Componente standalone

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

## 3. Checklist `data-ra-key` en plantillas Angular

- Aplica `data-ra-key` estático a botones, enlaces, formularios e inputs relevantes.
- Nunca enlaces datos personales o valores de usuario en `data-ra-key` (ej. evita `data-ra-key="row-{{user.email}}"`).
- Marca inputs sensibles sin necesidad de trazabilidad con `data-ra-ignore`.
- Valida el resultado en CI con `report-any audit --ui src --min-coverage 85`.
