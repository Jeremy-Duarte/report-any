import { validateTicketRef } from "./validator.js";
import type { ReportV1, TicketRef } from "./types.js";

export function normalizeTicketRef(input: unknown): TicketRef {
  const result = validateTicketRef(input, "$.ticket_ref");
  if (!result.valid) {
    const details = result.errors.map((e) => `${e.path}: ${e.message}`).join("; ");
    throw new Error(`Invalid TicketRef: ${details}`);
  }

  const raw = input as TicketRef;
  return {
    provider: raw.provider,
    id: raw.id,
    ...(raw.url !== undefined ? { url: raw.url } : {}),
    ...(raw.status !== undefined ? { status: raw.status } : {}),
    ...(raw.linked_at !== undefined ? { linked_at: raw.linked_at } : {}),
    ...(raw.meta !== undefined ? { meta: { ...raw.meta } } : {}),
  };
}

export function attachTicketRef(report: ReportV1, ticket_ref: TicketRef): ReportV1 {
  const normalized = normalizeTicketRef(ticket_ref);
  return {
    ...report,
    ticket_ref: normalized,
  };
}
