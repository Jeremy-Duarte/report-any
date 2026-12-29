# Ejemplo `node-headless`

Demo ejecutable en Node 26 sin DOM ni dependencias externas. Levanta un receptor HTTP local en `127.0.0.1:0`, verifica la firma HMAC-SHA256 con `signWebhookPayload` y `timingSafeEqualHex`, sanitiza datos sensibles antes de almacenar y enviar, y devuelve `ticket_ref`.

## Ejecucion

```sh
pnpm run build
node examples/node-headless/index.mjs
```
