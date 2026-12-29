export type SemanticKey = string; // ^[a-z][a-z0-9._:-]{0,127}$
export type ParameterizedRoute = string; // ^/[a-zA-Z0-9._~/:*-]{0,255}$
export type TargetSource = "data-ra-key" | "name" | "id" | "route" | "api" | "anonymous";
export type PrivacyMode = "key-only" | "key-only-sanitized-note";
export type KeyPolicy = "strict-allowlist" | "data-attr-only";
export type UnkeyedBehavior = "drop" | "anonymous-tag";
export type NamingConvention = "snake_case" | "camelCase";
export type SafePrimitive = string | number | boolean | null;
export type FlatSafeMap = Record<string, SafePrimitive>;
export type BusinessMetadata = Record<string, SafePrimitive | FlatSafeMap>;

export interface SerializationOptions {
  naming_convention?: NamingConvention;
  transform_custom_keys?: boolean;
}

export interface PseudonymizedSubject {
  user_token?: string;
  tenant_token?: string;
  entity_token?: string;
  device_token?: string;
  salt_epoch?: string;
}

export type StateProfile =
  | "desktop"
  | "tablet"
  | "mobile"
  | "kiosk"
  | "pos-terminal"
  | "headless"
  | "low-end"
  | "standard"
  | "high-end";

export interface StateFlags {
  offline?: boolean;
  profile?: StateProfile;
  low_ram?: boolean;
  app_version?: string;
  [allowedFlag: string]: boolean | string | undefined;
}

export type StateFlagRule =
  | { type: "boolean" }
  | { type: "semver" }
  | { type: "enum"; values: readonly string[] };

export interface BreadcrumbInput {
  type: "ui" | "navigation" | "network" | "error" | "lifecycle" | "custom";
  action: string;
  target_key: SemanticKey;
  target_source?: TargetSource;
  route?: ParameterizedRoute;
  http_method?: "GET" | "POST" | "PUT" | "PATCH" | "DELETE" | "HEAD" | "OPTIONS";
  http_status?: number;
  duration_ms?: number;
  meta?: FlatSafeMap;
}

export interface Breadcrumb extends BreadcrumbInput {
  seq: number;
  ts: string;
}

export interface StackFrame {
  fn?: string;
  file: string;
  line?: number;
  column?: number;
  in_app?: boolean;
}

export interface SanitizedError {
  name: string;
  message: string;
  code?: string;
  stack_frames?: StackFrame[];
}

export type TicketProvider = "control-room" | "github" | "linear" | "jira" | "custom";
export type TicketStatus = "open" | "triaged" | "in_progress" | "resolved" | "closed" | "duplicate";

export interface TicketRef {
  provider: TicketProvider;
  id: string;
  url?: string;
  status?: TicketStatus;
  linked_at?: string;
  meta?: FlatSafeMap;
}

export interface AttachmentRef {
  id: string;
  kind: "screenshot" | "log" | "trace" | "diagnostic" | "other";
  mime_type: string;
  size_bytes: number;
  sha256: string;
  storage_uri: string;
  redacted: true;
}

export interface PrivacyBlock {
  mode: PrivacyMode;
  scrubber_version: string;
  redaction_count: number;
  redacted_rules?: string[];
  key_policy?: KeyPolicy;
  pseudonymized?: boolean;
}

export interface ReportAppInfo {
  name: SemanticKey;
  version: string;
  environment?: "development" | "staging" | "production" | "test";
  build_id?: string;
  platform?: "web" | "electron" | "tauri" | "node" | "bun" | "mobile-webview";
}

export interface ReportEnvironment {
  runtime: "browser" | "node" | "electron" | "tauri" | "bun";
  os_family?: string;
  browser_family?: string;
  locale?: string;
  timezone?: string;
  viewport?: { width: number; height: number };
  online?: boolean;
  route?: ParameterizedRoute;
}

export interface ReportV1 {
  schema_version: "1.0";
  report_id: string;
  created_at: string;
  category: SemanticKey;
  user_note?: string;
  app: ReportAppInfo;
  subject?: PseudonymizedSubject;
  state_flags?: StateFlags;
  breadcrumbs: Breadcrumb[];
  environment: ReportEnvironment;
  error?: SanitizedError;
  error_fingerprint?: string;
  ticket_ref?: TicketRef;
  metadata?: BusinessMetadata;
  attachments?: AttachmentRef[];
  privacy: PrivacyBlock;
}

// ---------- 4 Interfaces Polimorficas Puras ----------

export interface ResolvedTargetKey {
  target_key: SemanticKey;
  target_source: TargetSource;
}

export interface KeyResolverElement {
  readonly tagName: string;
  getAttribute(name: string): string | null;
  closest(selector: string): KeyResolverElement | null;
}

export interface KeyResolverConfig {
  key_policy?: KeyPolicy;
  unkeyed_behavior?: UnkeyedBehavior;
  allowed_keys?: readonly string[];
  allowed_key_prefixes?: readonly string[];
}

export interface RecorderContext {
  record(input: BreadcrumbInput): void;
  captureError(error: unknown, context?: { target_key?: SemanticKey; route?: string }): void;
  sanitizeRoute(rawUrl: string): ParameterizedRoute;
  resolveTargetKey(element: KeyResolverElement): ResolvedTargetKey | null;
}

export interface RecorderPlugin {
  readonly name: string;
  start(ctx: RecorderContext): void;
  stop(): void;
}

export interface ScrubResult<T> {
  value: T;
  redaction_count: number;
  redacted_rules: readonly string[];
}

export interface ScrubberPlugin {
  readonly name: string;
  readonly version: string;
  scrub<T>(input: T): ScrubResult<T>;
}

export interface DefaultScrubberOptions {
  strict_pan_without_luhn?: boolean;
  max_depth?: number;
  local_secrets?: () => readonly string[];
}

export interface StoredQueueItem {
  report_id: string;
  report: ReportV1;
  attempts: number;
  enqueued_at: number;
  next_attempt_at: number;
  byte_size: number;
  last_error_code?: string;
}

export interface StorageAdapter {
  readonly name: string;
  list(): Promise<StoredQueueItem[]>;
  put(item: StoredQueueItem): Promise<void>;
  remove(report_id: string): Promise<void>;
  clear(): Promise<void>;
}

export interface SaltRecord {
  salt_hex: string;
  epoch: string;
  created_at_ms: number;
}

export interface SaltStorageAdapter {
  readonly name: string;
  load(): Promise<SaltRecord | null>;
  save(record: SaltRecord): Promise<void>;
  clear(): Promise<void>;
}

export type PseudonymNamespace = "user" | "tenant" | "entity" | "device";

export interface PseudonymousIdsInput {
  user_id?: string;
  tenant_id?: string;
  entity_id?: string;
  device_id?: string;
}

export interface PseudonymizerConfig {
  salt_storage?: SaltStorageAdapter;
  rotation_interval_days?: number | "session";
  now?: () => number;
}

export interface TransportContext {
  idempotency_key: string;
  attempt: number;
  signal?: AbortSignal;
  serialization?: SerializationOptions;
}

export interface TransportResult {
  ok: boolean;
  status_code?: number;
  retryable: boolean;
  error_message?: string;
  ticket_ref?: TicketRef;
  queued?: boolean;
}

export interface TransportAdapter {
  readonly name: string;
  send(report: ReportV1, ctx: TransportContext): Promise<TransportResult>;
}

// ---------- Validacion, Fingerprint y StateFlags ----------

export interface ValidationIssue {
  path: string;
  message: string;
  rule: string;
}

export interface ValidationResult {
  valid: boolean;
  errors: ValidationIssue[];
}

export interface ValidateReportOptions {
  normalize_keys?: boolean;
  transform_custom_keys?: boolean;
}

export interface ErrorFingerprintInput {
  error: Pick<SanitizedError, "name" | "message" | "stack_frames">;
  route?: string;
  target_key?: string;
}

export interface StateFlagsRegistryConfig {
  allowed_flags?: Record<string, StateFlagRule>;
  initial?: StateFlags;
}

export interface PrivacyConfig {
  mode?: PrivacyMode;
  key_policy?: KeyPolicy;
  unkeyed_behavior?: UnkeyedBehavior;
  allowed_keys?: readonly string[];
  allowed_key_prefixes?: readonly string[];
  route_patterns?: readonly string[];
  strict_pan_without_luhn?: boolean;
  pseudonymization?: {
    enabled: boolean;
    salt_storage?: SaltStorageAdapter;
    rotation_interval_days?: number | "session";
  };
}
