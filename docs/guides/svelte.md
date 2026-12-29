# Guía de integración para Svelte 4 / 5

`report-any` se integra con Svelte 4 y Svelte 5 sin wrappers adicionales usando el Web Component nativo `<report-any-frame>`.

## 1. Instalación

```sh
pnpm add @report-any/core @report-any/frame
```

## 2. Inicializar `Reporter` (Key-Only, TypeScript)

Crea `src/lib/report-any.ts` usando un guard SSR antes de instanciar `LocalStorageSaltAdapter`:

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
  app: { name: "svelte-app", version: "1.0.0", platform: "web" },
  serialization: { naming_convention: "snake_case", transform_custom_keys: false },
  privacy: {
    mode: "key-only",
    key_policy: "data-attr-only",
    unkeyed_behavior: "drop",
    route_patterns: ["/orders/:orderId/pay"],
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

### Variante JavaScript puro (`.mjs`, proyectos con `jsconfig.json`)

Si tu proyecto Svelte/SvelteKit usa `jsconfig.json` sin TypeScript, crea `src/lib/report-any.setup.mjs`:

```js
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
  app: { name: "svelte-app", version: "1.0.0", platform: "web" },
  serialization: { naming_convention: "snake_case", transform_custom_keys: false },
  privacy: {
    mode: "key-only",
    key_policy: "data-attr-only",
    unkeyed_behavior: "drop",
    route_patterns: ["/orders/:orderId/pay"],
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

Y en tu componente `.svelte` usa `<script>` sin `lang="ts"` ni `import type`:

```svelte
<script>
  import { onMount } from "svelte";
  import "@report-any/frame/register";
  import { reporter } from "$lib/report-any.setup.mjs";

  let frameEl = null;

  onMount(() => {
    reporter.start();
    if (frameEl) {
      frameEl.reporter = reporter;
      frameEl.categories = [
        { key: "checkout.payment_failed", label: "Fallo de pago" },
        { key: "ui.layout_broken", label: "Problema visual" },
      ];
    }
    return () => reporter.stop();
  });
</script>

<report-any-frame bind:this={frameEl} locale="es" />
```

## 3. Montar `<report-any-frame>` en Svelte

```svelte
<script lang="ts">
  import { onMount } from "svelte";
  import "@report-any/frame/register";
  import type { ReportAnyFrameElement } from "@report-any/frame";
  import { reporter } from "$lib/report-any";

  let frameEl: ReportAnyFrameElement | null = null;

  onMount(() => {
    reporter.start();
    if (frameEl) {
      frameEl.reporter = reporter;
      frameEl.categories = [
        { key: "checkout.payment_failed", label: "Fallo de pago" },
        { key: "ui.layout_broken", label: "Problema visual" },
      ];
    }
    return () => reporter.stop();
  });
</script>

<button type="button" data-ra-key="checkout.pay_submit">Pagar</button>
<input type="password" data-ra-ignore autocomplete="current-password" />

<report-any-frame bind:this={frameEl} locale="es" />
```

## 4. Checklist `data-ra-key` en Svelte

- Usa claves estáticas en minúsculas que cumplan `SemanticKey` (`^[a-z][a-z0-9._:-]{0,127}$`).
- **Prohibido** interpolar datos dinámicos o PII: nunca escribas ``data-ra-key="item-{userEmail}"`` ni ``data-ra-key={`row-${id}`}``.
- Marca contenedores con contraseñas, tokens o datos sensibles con `data-ra-ignore`.
- Ejecuta `report-any audit --ui src --min-coverage 85` en CI.
