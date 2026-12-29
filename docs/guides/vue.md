# Guía de integración para Vue 3

Vue 3 soporta `<report-any-frame>` de forma nativa declarando la etiqueta como custom element en la configuración del compilador.

## 1. Instalación

```sh
pnpm add @report-any/core @report-any/frame
```

## 2. Inicializar `Reporter` (con guard SSR)

Crea `src/report-any.ts` protegiendo `LocalStorageSaltAdapter` para entornos SSR (Nuxt 3 / Vue SSR):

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
  app: { name: "vue-app", version: "1.0.0", platform: "web" },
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

## 3. Configurar `isCustomElement`

En `vite.config.ts`:

```ts
export default {
  plugins: [
    vue({
      template: {
        compilerOptions: {
          isCustomElement: (tag: string) => tag === "report-any-frame",
        },
      },
    }),
  ],
};
```

## 4. Usar `<report-any-frame>` con template ref

```vue
<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from "vue";
import "@report-any/frame/register";
import type { ReportAnyFrameElement } from "@report-any/frame";
import { reporter } from "./report-any";

const frameRef = ref<ReportAnyFrameElement | null>(null);

onMounted(() => {
  reporter.start();
  if (frameRef.value) {
    frameRef.value.reporter = reporter;
    frameRef.value.categories = [
      { key: "checkout.payment_failed", label: "Fallo de pago" },
      { key: "ui.layout_broken", label: "Problema visual" },
    ];
  }
});

onBeforeUnmount(() => {
  reporter.stop();
});
</script>

<template>
  <button type="button" data-ra-key="checkout.pay_submit">Confirmar</button>
  <input type="password" data-ra-ignore autocomplete="current-password" />
  <report-any-frame ref="frameRef" locale="es" />
</template>
```

## 5. Checklist `data-ra-key` en Vue

- Usa `data-ra-key="..."` estático.
- **Evita** `:data-ra-key="expr"` o `v-bind:data-ra-key="expr"` con variables de usuario; `report-any audit` lo reporta como `unsafe-dynamic-ra-key`.
- Los modificadores de eventos Vue (`@click.prevent`, `@click.stop`, `@submit.prevent`, `@input.lazy`, `v-on:click.prevent`) son detectados como controles interactivos por `report-any audit`.
- Envuelve formularios sensibles con `data-ra-ignore`.
