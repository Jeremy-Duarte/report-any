import { serializeReport } from "../serialization.js";
import type {
  ConsoleLoggerLike,
  ConsoleTransportConfig,
  ReportV1,
  SerializationOptions,
  TransportAdapter,
  TransportContext,
  TransportResult,
} from "../types.js";

export class ConsoleTransport implements TransportAdapter {
  public readonly name = "console";
  private readonly serialization: SerializationOptions;
  private readonly logger: ConsoleLoggerLike;
  private readonly prefix: string;
  private readonly pretty: boolean;

  constructor(config: ConsoleTransportConfig = {}) {
    this.serialization = {
      naming_convention: config.serialization?.naming_convention ?? "snake_case",
      transform_custom_keys: config.serialization?.transform_custom_keys ?? false,
    };
    this.logger = config.logger ?? console;
    this.prefix = config.prefix ?? "[report-any]";
    this.pretty = config.pretty ?? false;
  }

  async send(report: ReportV1, ctx: TransportContext): Promise<TransportResult> {
    const effectiveSerialization: SerializationOptions = {
      naming_convention:
        ctx.serialization?.naming_convention ?? this.serialization.naming_convention ?? "snake_case",
      transform_custom_keys:
        ctx.serialization?.transform_custom_keys ??
        this.serialization.transform_custom_keys ??
        false,
    };

    const payload = serializeReport(report, effectiveSerialization);
    const serialized = this.pretty ? JSON.stringify(payload, null, 2) : JSON.stringify(payload);
    const logFn = typeof this.logger.info === "function" ? this.logger.info : this.logger.log;
    logFn.call(this.logger, `${this.prefix} ${serialized}`);

    return {
      ok: true,
      status_code: 200,
      retryable: false,
    };
  }
}
