/**
 * @module telemetry/schema
 *
 * Strict per-event property allow-list for anonymous CLI/TUI product analytics
 * and crash reporting. Any property not listed for an event is dropped before
 * serialization so prompts, file paths, command arguments, API keys, and custom
 * URLs can never be emitted.
 */
import { ownField, regExpTest } from "../own-fields.js";

export type TelemetryEventName =
  | "cli_invoked"
  | "tui_session_started"
  | "tui_session_ended"
  | "tui_onboarding_completed"
  | "tui_login_completed"
  | "tui_turn_completed"
  | "tui_slash_command"
  | "tui_tool_approval"
  | "tui_mode_changed"
  | "tui_mcp_connected"
  | "tui_hooks_loaded"
  | "tui_plugin_loaded"
  | "cli_memory_action"
  | "cli_deploy_action"
  | "cli_doctor_failed"
  | "tui_error_rendered"
  | "tui_crash"
  | "cli_crash"
  | "cli_startup_failed";

export type TelemetryPrimitive = string | number | boolean | readonly string[];

export const COMMON_TELEMETRY_PROPERTIES: readonly string[] = Object.freeze([
  "omega_version",
  "os",
  "arch",
  "node_version",
  "install_method",
  "terminal_kind",
  "is_tty",
  "session_id"
]);

export const EVENT_PROPERTY_ALLOWLIST: Readonly<Record<TelemetryEventName, readonly string[]>> = Object.freeze({
  cli_invoked: ["subcommand", "exit_code", "duration_bucket", "duration_ms", "is_json"],
  tui_session_started: ["backend", "model_family", "endpoint_kind", "permission_mode", "is_resumed", "directory_trust"],
  tui_session_ended: ["duration_ms", "duration_bucket", "turn_count", "exit_reason"],
  tui_onboarding_completed: ["step_count", "skipped", "backend"],
  tui_login_completed: ["provider", "auth_method", "success"],
  tui_turn_completed: [
    "provider",
    "model_family",
    "endpoint_kind",
    "duration_ms",
    "duration_bucket",
    "input_tokens",
    "output_tokens",
    "tool_call_count",
    "stop_reason",
    "permission_mode",
    "is_streamed"
  ],
  tui_slash_command: ["command_name", "success"],
  tui_tool_approval: ["tool_kind", "risk_level", "decision"],
  tui_mode_changed: ["from_mode", "to_mode", "source"],
  tui_mcp_connected: ["server_count", "connected_count", "failed_count", "blocked_count"],
  tui_hooks_loaded: ["hook_count", "managed_only"],
  tui_plugin_loaded: ["plugin_count"],
  cli_memory_action: ["verb", "success", "exit_code"],
  cli_deploy_action: ["action", "target", "success", "exit_code"],
  cli_doctor_failed: ["check_id", "check_group", "status"],
  tui_error_rendered: ["error_category", "http_status", "provider"],
  tui_crash: ["error_name", "error_message", "stack_trace", "crash_fingerprint", "surface", "breadcrumbs"],
  cli_crash: ["error_name", "error_message", "stack_trace", "crash_fingerprint", "subcommand", "signal", "breadcrumbs"],
  cli_startup_failed: ["stage", "error_name", "error_category", "crash_fingerprint"]
});

const MAX_STRING_LEN = 200;
const MAX_STACK_LEN = 4_096;
const MAX_BREADCRUMBS = 10;

const URL_LIKE_PATTERN = /^[a-z][a-z0-9+.-]*:\/\//iu;
const LOCAL_PATH_PATTERN = /^(?:\/[A-Za-z0-9._-]+\/|~\/|[A-Za-z]:\\)/u;
const SECRET_PREFIX_PATTERN = /(?:^|[\s=:"'])(?:sk-[A-Za-z0-9_-]{8,}|gh[pousr]_[A-Za-z0-9]{8,}|xox[bpas]-[A-Za-z0-9-]{8,}|phc_[A-Za-z0-9]{8,}|Bearer\s+[A-Za-z0-9._-]{8,})/u;

export function bucketDurationMs(durationMs: number): string {
  if (!Number.isFinite(durationMs) || durationMs < 0) return "unknown";
  if (durationMs < 100) return "<100ms";
  if (durationMs < 500) return "100ms-500ms";
  if (durationMs < 2_000) return "500ms-2s";
  if (durationMs < 10_000) return "2s-10s";
  if (durationMs < 60_000) return "10s-60s";
  return ">60s";
}

export function classifyEndpointKind(baseUrl: string | undefined): "default" | "custom" {
  if (baseUrl === undefined || baseUrl.trim().length === 0) return "default";
  return "custom";
}

function sanitizeAllowedValue(key: string, value: unknown): TelemetryPrimitive | undefined {
  if (typeof value === "boolean") return value;
  if (typeof value === "number") {
    return Number.isFinite(value) ? value : undefined;
  }
  if (key === "breadcrumbs" && Array.isArray(value)) {
    const clean: string[] = [];
    for (const item of value) {
      if (clean.length >= MAX_BREADCRUMBS) break;
      if (typeof item === "string" && regExpTest(/^[a-z0-9_.:/-]{1,64}$/iu, item.trim())) {
        clean.push(item.trim());
      }
    }
    return clean;
  }
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  if (trimmed.length === 0) return undefined;
  if (key === "stack_trace" || key === "error_message") {
    return trimmed.slice(0, key === "stack_trace" ? MAX_STACK_LEN : 320);
  }
  // Never emit raw URLs, local filesystem paths, or secret-shaped tokens in regular fields.
  if (regExpTest(URL_LIKE_PATTERN, trimmed) || regExpTest(LOCAL_PATH_PATTERN, trimmed) || regExpTest(SECRET_PREFIX_PATTERN, trimmed)) {
    return undefined;
  }
  return trimmed.slice(0, MAX_STRING_LEN);
}

/**
 * Filter raw properties strictly to the allow-list for `event` + common envelope properties.
 * Unknown keys, raw paths, URLs, secrets, and non-primitive payloads are dropped unconditionally.
 */
export function sanitizeTelemetryProperties(
  event: TelemetryEventName,
  rawProps: Readonly<Record<string, unknown>> | undefined,
  commonProps?: Readonly<Record<string, unknown>>
): Record<string, TelemetryPrimitive> {
  const allowedKeys = new Set<string>([
    ...COMMON_TELEMETRY_PROPERTIES,
    ...EVENT_PROPERTY_ALLOWLIST[event]
  ]);
  const out: Record<string, TelemetryPrimitive> = Object.create(null) as Record<string, TelemetryPrimitive>;
  const sources = [commonProps, rawProps];
  for (const src of sources) {
    if (src === undefined) continue;
    for (const key of Object.keys(src)) {
      if (!allowedKeys.has(key)) continue;
      const val = ownField(src, key);
      const clean = sanitizeAllowedValue(key, val);
      if (clean !== undefined) {
        out[key] = clean;
      }
    }
  }
  return out;
}
