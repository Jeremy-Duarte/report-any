# Guía: `TransportAdapter` custom y patrón sidecar

`report-any` no conoce ni importa la lógica interna de tu backend o sidecar. Cualquier integración personalizada se conecta implementando la interfaz `TransportAdapter` y combinándola opcionalmente con `OfflineStorageTransport`.

Consulta el ejemplo ejecutable completo en [examples/custom-transport-sidecar/](../../examples/custom-transport-sidecar/).

## 1. Contrato `TransportAdapter`

```ts
import {
  OfflineStorageTransport,
  IndexedDbStorageAdapter,
  createReporter,
  serializeReport,
  type ReportV1,
  type TransportAdapter,
  type TransportContext,
  type TransportResult,
} from "@report-any/core";

export class PosSidecarTransport implements TransportAdapter {
  readonly name = "pos-sidecar";
  constructor(private readonly sidecarUrl: string) {}

  async send(report: ReportV1, ctx: TransportContext): Promise<TransportResult> {
    const naming = ctx.serialization?.naming_convention ?? "snake_case";
    const payload = serializeReport(report, ctx.serialization);

    const res = await fetch(`${this.sidecarUrl}/v1/incidents`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json; charset=utf-8",
        "X-Report-Any-Id": ctx.idempotency_key,
        "X-Report-Any-Fingerprint": report.error_fingerprint ?? "",
        "X-Report-Any-Naming": naming,
      },
      body: JSON.stringify(payload),
      signal: ctx.signal,
    });

    if (!res.ok) {
      return {
        ok: false,
        status_code: res.status,
        retryable: res.status === 408 || res.status === 429 || res.status >= 500,
        error_message: `Sidecar responded ${res.status}`,
      };
    }

    const body = (await res.json()) as { ticket_id?: string; ticket_url?: string };
    return {
      ok: true,
      status_code: res.status,
      retryable: false,
      ...(body.ticket_id
        ? {
            ticket_ref: {
              provider: "control-room",
              id: body.ticket_id,
              ...(body.ticket_url ? { url: body.ticket_url } : {}),
              status: "open",
            },
          }
        : {}),
    };
  }
}
```

## 2. Cola offline persistente y doble scrubbing

Envuelve el transport custom con `OfflineStorageTransport`:

```ts
export const reporter = createReporter({
  app: { name: "project-pos", version: "1.0.0", platform: "tauri" },
  serialization: { naming_convention: "snake_case", transform_custom_keys: false },
  transport: new OfflineStorageTransport({
    inner: new PosSidecarTransport("http://127.0.0.1:47120"),
    storage: new IndexedDbStorageAdapter({ dbName: "pos-report-queue" }),
  }),
});
```

- `report` ya pasó doble scrubbing (`DefaultScrubberPlugin`) antes de entrar a `send()`.
- Cuando `retryable: true` o sin conexión, el reporte se encola con idempotencia por `report_id`, límite default de `100` items / `2 MiB` / `64 KiB` y backoff exponencial con jitter.
- Si el sidecar devuelve `ticket_ref`, `Reporter` lo adjunta de forma inmutable al reporte final mediante `attachTicketRef()`.

## 3. Checklist de pruebas del transport

- Verificar envío en `snake_case` y `camelCase` respetando `X-Report-Any-Naming`.
- Confirmar que respuestas `408`, `429` y `5xx` se marcan como `retryable: true` y otros `4xx` como `retryable: false`.
- Comprobar deduplicación idempotente por `X-Report-Any-Id` y agrupación por `X-Report-Any-Fingerprint`.
- Validar el `ticket_ref` retornado contra `validateTicketRef()`.
