export type FrameLocale = "es" | "en";

export interface FrameMessages {
  triggerLabel: string;
  triggerAriaLabel: string;
  dialogTitle: string;
  closeLabel: string;
  categoryLabel: string;
  categoryPlaceholder: string;
  privacyNoticeKeyOnly: string;
  noteLabel: string;
  noteAntiPiiWarning: string;
  notePlaceholder: string;
  noteCharCountLabel: string;
  noteRedactionsLabel: string;
  noteSanitizedPreviewLabel: string;
  previewLabel: string;
  previewEmpty: string;
  submitLabel: string;
  submittingLabel: string;
  cancelLabel: string;
  submittedTitle: string;
  queuedTitle: string;
  reportIdLabel: string;
  ticketRefLabel: string;
  ticketLinkLabel: string;
  doneLabel: string;
  errorTitle: string;
  retryLabel: string;
  errorNoReporter: string;
  errorInvalidCategory: string;
  errorSubmissionFailed: string;
}

export const FRAME_MESSAGES: Readonly<Record<FrameLocale, Readonly<FrameMessages>>> = {
  es: {
    triggerLabel: "Reportar problema",
    triggerAriaLabel: "Abrir formulario para reportar problema",
    dialogTitle: "Reportar problema",
    closeLabel: "Cerrar",
    categoryLabel: "Categoría",
    categoryPlaceholder: "Selecciona una categoría",
    privacyNoticeKeyOnly:
      "Modo privado Key-Only: solo se envían claves semánticas, estado seguro y pasos previos sin valores de formularios ni texto libre.",
    noteLabel: "Nota breve (opcional, sanitizada)",
    noteAntiPiiWarning: "No ingreses nombres, contraseñas, teléfonos, correos ni montos",
    notePlaceholder: "Describe brevemente qué ocurrió...",
    noteCharCountLabel: "Caracteres",
    noteRedactionsLabel: "Redacciones en vivo",
    noteSanitizedPreviewLabel: "Vista previa sanitizada",
    previewLabel: "Vista previa del reporte (solo lectura)",
    previewEmpty: "Selecciona una categoría para previsualizar el JSON sanitizado.",
    submitLabel: "Enviar reporte",
    submittingLabel: "Enviando...",
    cancelLabel: "Cancelar",
    submittedTitle: "Reporte enviado",
    queuedTitle: "Guardado en cola local (pendiente de envío)",
    reportIdLabel: "ID de reporte",
    ticketRefLabel: "Ticket vinculado",
    ticketLinkLabel: "Ver ticket",
    doneLabel: "Cerrar",
    errorTitle: "No se pudo enviar el reporte",
    retryLabel: "Intentar de nuevo",
    errorNoReporter: "No hay un reporter configurado en este componente.",
    errorInvalidCategory: "Selecciona una categoría válida antes de enviar.",
    errorSubmissionFailed: "El envío falló. Intenta nuevamente más tarde.",
  },
  en: {
    triggerLabel: "Report issue",
    triggerAriaLabel: "Open issue reporting dialog",
    dialogTitle: "Report an issue",
    closeLabel: "Close",
    categoryLabel: "Category",
    categoryPlaceholder: "Select a category",
    privacyNoticeKeyOnly:
      "Key-Only privacy mode: only semantic keys, safe state flags, and prior steps are sent—never form values or free text.",
    noteLabel: "Short note (optional, sanitized)",
    noteAntiPiiWarning: "Do not enter names, passwords, phone numbers, emails, or amounts",
    notePlaceholder: "Briefly describe what happened...",
    noteCharCountLabel: "Characters",
    noteRedactionsLabel: "Live redactions",
    noteSanitizedPreviewLabel: "Sanitized preview",
    previewLabel: "Report preview (read-only)",
    previewEmpty: "Select a category to preview the sanitized JSON payload.",
    submitLabel: "Send report",
    submittingLabel: "Sending...",
    cancelLabel: "Cancel",
    submittedTitle: "Report submitted",
    queuedTitle: "Saved to local queue (pending delivery)",
    reportIdLabel: "Report ID",
    ticketRefLabel: "Linked ticket",
    ticketLinkLabel: "Open ticket",
    doneLabel: "Close",
    errorTitle: "Could not submit report",
    retryLabel: "Try again",
    errorNoReporter: "No reporter instance is configured on this component.",
    errorInvalidCategory: "Select a valid category before submitting.",
    errorSubmissionFailed: "Submission failed. Please try again later.",
  },
};

export function resolveMessages(
  locale: FrameLocale = "es",
  overrides?: Partial<FrameMessages>,
): FrameMessages {
  const base = locale === "en" ? FRAME_MESSAGES.en : FRAME_MESSAGES.es;
  const resolved: FrameMessages = { ...base };

  if (overrides) {
    for (const key of Object.keys(base) as Array<keyof FrameMessages>) {
      const value = overrides[key];
      if (typeof value === "string") {
        resolved[key] = value;
      }
    }
  }

  return resolved;
}
