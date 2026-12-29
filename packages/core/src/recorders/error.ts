import type {
  ErrorEventLike,
  ErrorRecorderOptions,
  ErrorTargetLike,
  RecorderContext,
  RecorderPlugin,
} from "../types.js";

function resolveDefaultErrorTarget(): ErrorTargetLike | undefined {
  const candidate = globalThis as unknown as Partial<ErrorTargetLike>;
  if (
    typeof candidate.addEventListener === "function" &&
    typeof candidate.removeEventListener === "function"
  ) {
    return candidate as ErrorTargetLike;
  }
  return undefined;
}

function extractErrorPayload(event: ErrorEventLike): unknown {
  if (event.error !== undefined && event.error !== null) {
    return event.error;
  }

  const message = typeof event.message === "string" ? event.message : "Unhandled error";
  const filename = typeof event.filename === "string" ? event.filename : undefined;
  const line =
    typeof event.lineno === "number" && Number.isInteger(event.lineno) && event.lineno >= 0
      ? event.lineno
      : undefined;
  const column =
    typeof event.colno === "number" && Number.isInteger(event.colno) && event.colno >= 0
      ? event.colno
      : undefined;

  if (filename !== undefined) {
    return {
      name: "Error",
      message,
      stack_frames: [
        {
          file: filename,
          ...(line !== undefined ? { line } : {}),
          ...(column !== undefined ? { column } : {}),
          in_app: true,
        },
      ],
    };
  }

  return { name: "Error", message };
}

export class ErrorRecorder implements RecorderPlugin {
  public readonly name = "error";
  private readonly explicitTarget: ErrorTargetLike | EventTarget | undefined;
  private readonly captureErrorEvents: boolean;
  private readonly captureUnhandledRejection: boolean;
  private activeTarget: ErrorTargetLike | null = null;
  private errorListener: ((event: ErrorEventLike) => void) | null = null;
  private rejectionListener: ((event: ErrorEventLike) => void) | null = null;

  constructor(options: ErrorRecorderOptions = {}) {
    this.explicitTarget = options.target;
    this.captureErrorEvents = options.capture_error ?? true;
    this.captureUnhandledRejection = options.capture_unhandled_rejection ?? true;
  }

  start(ctx: RecorderContext): void {
    if (this.activeTarget !== null) {
      return;
    }

    const rawTarget = this.explicitTarget ?? resolveDefaultErrorTarget();
    if (!rawTarget) {
      return;
    }

    const target = rawTarget as ErrorTargetLike;
    this.activeTarget = target;

    if (this.captureErrorEvents) {
      const errorListener = (event: ErrorEventLike) => {
        if (event === null || typeof event !== "object") {
          return;
        }
        ctx.captureError(extractErrorPayload(event), { target_key: "runtime.error" });
      };
      this.errorListener = errorListener;
      target.addEventListener("error", errorListener);
    }

    if (this.captureUnhandledRejection) {
      const rejectionListener = (event: ErrorEventLike) => {
        if (event === null || typeof event !== "object") {
          return;
        }
        ctx.captureError(event.reason, { target_key: "runtime.unhandled_rejection" });
      };
      this.rejectionListener = rejectionListener;
      target.addEventListener("unhandledrejection", rejectionListener);
    }
  }

  stop(): void {
    if (this.activeTarget === null) {
      return;
    }
    if (this.errorListener) {
      this.activeTarget.removeEventListener("error", this.errorListener);
    }
    if (this.rejectionListener) {
      this.activeTarget.removeEventListener("unhandledrejection", this.rejectionListener);
    }
    this.errorListener = null;
    this.rejectionListener = null;
    this.activeTarget = null;
  }
}
