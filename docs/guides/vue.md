# Guía de integración para Vue 3

Vue 3 soporta `<report-any-frame>` de forma nativa declarando la etiqueta como custom element en la configuración del compilador.

## 1. Instalación

```sh
pnpm add @report-any/core @report-any/frame
```

## 2. Configurar `isCustomElement`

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

## 3. Usar `<report-any-frame>` con template ref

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

## 4. Checklist `data-ra-key` en Vue

- Usa `data-ra-key="..."` estático.
- **Evita** `:data-ra-key="expr"` o `v-bind:data-ra-key="expr"` con variables de usuario; `report-any audit` lo reporta como `unsafe-dynamic-ra-key`.
- Envuelve formularios sensibles con `data-ra-ignore`.
