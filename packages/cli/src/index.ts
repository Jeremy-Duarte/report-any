export { runCli } from "./bin.js";
export {
  CLI_VERSION,
  CliError,
  EXIT_COVERAGE_BELOW_MIN,
  EXIT_ERROR,
  EXIT_OK,
  EXIT_PRIVACY_VIOLATION,
  type CliIo,
} from "./args.js";
export {
  detectProjectStack,
  type DetectedProjectStack,
  type DetectedStackName,
} from "./stack-detector.js";
export {
  generateIntegrationSnippet,
  type GenerateSnippetOptions,
  type GeneratedIntegrationSnippet,
} from "./snippet-generator.js";
export {
  auditReportPayload,
  auditReportsPath,
  type AuditCategory,
  type AuditFinding,
  type AuditReportsResult,
  type AuditSeverity,
} from "./audit/privacy-auditor.js";
export {
  scanUiCoveragePath,
  scanUiTemplateContent,
  type UiAllowlistConfig,
  type UiCoverageScanResult,
} from "./audit/ui-coverage-scanner.js";
export { formatSarifReport } from "./audit/sarif.js";
export {
  joinBaseUrl,
  resolveBreadcrumbLocator,
  resolveParameterizedRoute,
  type ResolvedLocator,
} from "./replay/locator-resolver.js";
export {
  buildReplayPlan,
  buildReproSteps,
  getSyntheticFixtureValue,
  type BuildReplayPlanOptions,
  type ReplayPlan,
  type ReplayStep,
} from "./replay/synthetic-fixtures.js";
export {
  StrictLocatorError,
  exportPlaywrightTest,
  type ExportTestMode,
  type ExportTestOptions,
} from "./replay/playwright-exporter.js";
export { exportCypressTest } from "./replay/cypress-exporter.js";
export {
  runCdpReplay,
  type CdpObservedException,
  type CdpReplayOptions,
  type CdpReplayResult,
} from "./replay/cdp-driver.js";
export {
  createMcpContext,
  handleMcpRequest,
  runMcpStdioServer,
  type McpServerOptions,
} from "./mcp/server.js";
export { MCP_TOOLS, callMcpTool } from "./mcp/tools.js";
export {
  RESOURCE_TEMPLATES,
  STATIC_RESOURCES,
  listMcpResources,
  readMcpResource,
  type McpServerContext,
} from "./mcp/resources.js";
