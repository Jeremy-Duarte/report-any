# Guía de integración para React 18 / 19

`@report-any/frame` funciona directamente en React 18 y 19 mediante refs al Web Component `<report-any-frame>`, sin librerías intermedias.

## 1. Instalación

```sh
pnpm add @report-any/core @report-any/frame
```

## 2. Configurar `Reporter`

Usa un guard SSR antes de instanciar `LocalStorageSaltAdapter` (Next.js / React SSR):

```ts
import {
  DomKeyOnlyRecorder,
  ErrorRecorder,
  HttpWebhookTransport,
  LocalStorageSaltAdapter,
  MemorySaltAdapter,
  MemoryStorageAdapter,
  OfflineStorageTransport,
  createReporter,
} from "@report-any/core";

const saltStorage =
  typeof globalThis.localStorage !== "undefined"
    ? new LocalStorageSaltAdapter()
    : new MemorySaltAdapter();

export const reporter = createReporter({
  app: { name: "react-app", version: "1.0.0", platform: "web" },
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
  recorders: [new DomKeyOnlyRecorder(), new ErrorRecorder()],
  transport: new OfflineStorageTransport({
    inner: new HttpWebhookTransport({ endpoint: "/api/reports" }),
    storage: new MemoryStorageAdapter(),
  }),
});
```

## 3. Enlazar `<report-any-frame>` con `useRef` y `useEffect`

`@report-any/frame` ya exporta `ReportAnyFrameAttributes` y `ReportAnyFrameJSXProps` y aumenta `JSX.IntrinsicElements` / `React.JSX.IntrinsicElements` para React 18 y 19, por lo que no se requiere un archivo `.d.ts` manual en el proyecto consumidor.

```tsx
import { useEffect, useRef } from "react";
import "@report-any/frame/register";
import type { FrameQueuedEventDetail, ReportAnyFrameElement } from "@report-any/frame";
import { reporter } from "./report-any";

export function SupportFrame() {
  const frameRef = useRef<ReportAnyFrameElement | null>(null);

  useEffect(() => {
    reporter.start();
    const el = frameRef.current;
    if (!el) return () => reporter.stop();

    el.reporter = reporter;
    el.categories = [
      { key: "auth.login_failed", label: "Error de acceso" },
      { key: "ui.freeze", label: "Pantalla bloqueada" },
    ];

    const onSubmitted = (event: Event) => {
      const detail = (event as CustomEvent<{ report_id: string }>).detail;
      console.info("Reporte enviado:", detail.report_id);
    };
    const onQueued = (event: Event) => {
      const detail = (event as CustomEvent<FrameQueuedEventDetail>).detail;
      console.info("Reporte en cola local:", detail.report_id);
    };

    el.addEventListener("ra:submitted", onSubmitted);
    el.addEventListener("ra:queued", onQueued);
    return () => {
      el.removeEventListener("ra:submitted", onSubmitted);
      el.removeEventListener("ra:queued", onQueued);
      reporter.stop();
    };
  }, []);

  return <report-any-frame ref={frameRef} locale="es" />;
}
```

## 4. Checklist `data-ra-key` en JSX/TSX

- Asigna `data-ra-key="checkout.pay_submit"` como literal estático.
- **Nunca** uses ``data-ra-key={`item-${userEmail}`}`` ni `data-ra-key={row.email}`. `report-any audit` marca cualquier interpolación dinámica como hallazgo crítico `unsafe-dynamic-ra-key` (exit `2`).
- Marca áreas privadas con `data-ra-ignore`.
- No actives `allow-sanitized-note` salvo que el `Reporter` use explícitamente `privacy.mode: "key-only-sanitized-note"`.
