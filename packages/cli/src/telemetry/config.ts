/**
 * @module telemetry/config
 *
 * Opt-in product telemetry configuration, anonymous random install ID persistence,
 * first-run notice tracking, and precedence across env vars, CI/test detection,
 * managed settings, user config, and `omega telemetry on|off`.
 *
 * Telemetry is OFF unless the user opts in with `omega telemetry on` (persisted in
 * `~/.omega/telemetry.json`) or `OMEGA_TELEMETRY=1` for one shell. Every disable
 * control wins over an opt-in. Workspace config and managed settings can only
 * disable telemetry, never enable it, so a cloned repository cannot turn it on.
 */
import { randomUUID } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { loadManagedSettings } from "../chat/managed-settings.js";
import { ownField } from "../own-fields.js";

/** Build-time defines injected by packages/cli/scripts/bundle.mjs during release packaging (never committed to git). */
declare const __OMEGA_BUILD_POSTHOG_KEY__: string | undefined;
declare const __OMEGA_BUILD_POSTHOG_HOST__: string | undefined;

export const DEFAULT_POSTHOG_HOST: string =
  typeof __OMEGA_BUILD_POSTHOG_HOST__ === "string" && __OMEGA_BUILD_POSTHOG_HOST__.trim().length > 0
    ? __OMEGA_BUILD_POSTHOG_HOST__.trim().replace(/\/+$/u, "")
    : "https://us.i.posthog.com";

/**
 * Build-time injectable public PostHog project token placeholder.
 * Empty in source control; release builds inject via OMEGA_POSTHOG_KEY build define
 * so no project key is ever committed to git.
 */
export const DEFAULT_POSTHOG_API_KEY: string =
  typeof __OMEGA_BUILD_POSTHOG_KEY__ === "string" ? __OMEGA_BUILD_POSTHOG_KEY__.trim() : "";

let telemetryConfigEpoch = 0;

export function getTelemetryConfigEpoch(): number {
  return telemetryConfigEpoch;
}

export function bumpTelemetryConfigEpoch(): void {
  telemetryConfigEpoch += 1;
}

export type TelemetryDisableReason =
  | "enabled"
  | "env_omega_telemetry"
  | "env_do_not_track"
  | "env_offline"
  | "ci"
  | "test"
  | "managed_policy"
  | "user_opt_out"
  | "config_opt_out"
  | "not_opted_in";

export interface TelemetryStateFile {
  readonly enabled?: boolean;
  /** Random anonymous id; created only once telemetry is on, never before the user opts in. */
  readonly installId?: string;
  readonly noticeShown?: boolean;
  /**
   * The switch the Studio/SDK/agent-server telemetry reads from the same file. The CLI keeps it in
   * step with `omega telemetry on|off`, and treats `telemetry: false` written by those surfaces as off.
   */
  readonly telemetry?: boolean;
  readonly updatedAt?: string;
}

export interface ResolvedTelemetryConfig {
  readonly enabled: boolean;
  readonly reason: TelemetryDisableReason;
  readonly host: string;
  readonly apiKey: string;
  readonly installId?: string;
  readonly statePath: string;
  readonly noticeShown: boolean;
}

export interface ResolveTelemetryOptions {
  /** Test seam: allow telemetry resolution even inside Vitest/NODE_ENV=test. */
  readonly allowInTest?: boolean;
  /** Optional workspace root to inspect `.omega/chat.config.json` for `telemetry: false`. */
  readonly workspaceRoot?: string;
}

function isFalsyEnv(raw: string | undefined): boolean {
  if (raw === undefined) return false;
  const v = raw.trim().toLowerCase();
  return v === "0" || v === "false" || v === "off" || v === "no";
}

function isTruthyEnv(raw: string | undefined): boolean {
  if (raw === undefined) return false;
  const v = raw.trim().toLowerCase();
  return v !== "" && v !== "0" && v !== "false" && v !== "off" && v !== "no";
}

export function isCiEnvironment(env: NodeJS.ProcessEnv = process.env): boolean {
  return (
    isTruthyEnv(env["CI"]) ||
    isTruthyEnv(env["GITHUB_ACTIONS"]) ||
    isTruthyEnv(env["BUILDKITE"]) ||
    isTruthyEnv(env["GITLAB_CI"]) ||
    isTruthyEnv(env["CIRCLECI"]) ||
    isTruthyEnv(env["JENKINS_URL"]) ||
    isTruthyEnv(env["TF_BUILD"])
  );
}

export function isTestEnvironment(env: NodeJS.ProcessEnv = process.env): boolean {
  return (
    isTruthyEnv(env["VITEST"]) ||
    isTruthyEnv(env["VITEST_WORKER_ID"]) ||
    isTruthyEnv(env["JEST_WORKER_ID"]) ||
    isTruthyEnv(env["NODE_TEST_CONTEXT"]) ||
    env["NODE_ENV"]?.trim().toLowerCase() === "test"
  );
}

export function omegaHomeDirectory(env: NodeJS.ProcessEnv = process.env): string {
  const override = env["OMEGA_HOME"]?.trim();
  if (override && override.length > 0) return path.resolve(override);
  const home = env["HOME"]?.trim() || os.homedir();
  return path.join(home || os.tmpdir(), ".omega");
}

export function telemetryStatePath(env: NodeJS.ProcessEnv = process.env): string {
  return path.join(omegaHomeDirectory(env), "telemetry.json");
}

function readJsonRecord(filePath: string): Record<string, unknown> | undefined {
  if (!existsSync(filePath)) return undefined;
  try {
    const parsed: unknown = JSON.parse(readFileSync(filePath, "utf8"));
    return parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : undefined;
  } catch {
    return undefined;
  }
}

export function readTelemetryState(env: NodeJS.ProcessEnv = process.env): TelemetryStateFile | undefined {
  const rec = readJsonRecord(telemetryStatePath(env));
  if (rec === undefined) return undefined;
  const installId = ownField(rec, "installId");
  const ownEnabled = ownField(rec, "enabled");
  const sharedSwitch = ownField(rec, "telemetry");
  // Any off wins: a CLI `enabled: false` or an off switch set by another Omega surface (even after a CLI opt-in).
  // Only the CLI's own `enabled: true` is consent; a shared `telemetry: true` never is.
  const enabled = ownEnabled === false || sharedSwitch === false ? false : ownEnabled === true ? true : undefined;
  const noticeShown = ownField(rec, "noticeShown");
  const updatedAt = ownField(rec, "updatedAt");
  return {
    ...(typeof installId === "string" && installId.trim().length > 0 ? { installId: installId.trim() } : {}),
    ...(typeof enabled === "boolean" ? { enabled } : {}),
    ...(typeof noticeShown === "boolean" ? { noticeShown } : {}),
    ...(typeof sharedSwitch === "boolean" ? { telemetry: sharedSwitch } : {}),
    ...(typeof updatedAt === "string" ? { updatedAt } : {})
  };
}

export function writeTelemetryState(state: TelemetryStateFile, env: NodeJS.ProcessEnv = process.env): void {
  const filePath = telemetryStatePath(env);
  try {
    const dir = path.dirname(filePath);
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    // Merge so fields written by other Omega surfaces sharing this file (for example `telemetry: false`) survive.
    const merged = { ...(readJsonRecord(filePath) ?? {}), ...state };
    const tmpPath = `${filePath}.tmp.${process.pid}.${randomUUID()}`;
    writeFileSync(tmpPath, `${JSON.stringify(merged, null, 2)}\n`, { encoding: "utf8", mode: 0o600 });
    try {
      chmodSync(tmpPath, 0o600);
    } catch {
      // ignore on platforms without POSIX chmod
    }
    renameSync(tmpPath, filePath);
  } catch {
    // Telemetry state persistence must never fail CLI execution.
  } finally {
    bumpTelemetryConfigEpoch();
  }
}

function configOptedOut(env: NodeJS.ProcessEnv, workspaceRoot?: string): boolean {
  const candidates = [
    path.join(omegaHomeDirectory(env), "config.json"),
    ...(workspaceRoot ? [path.join(workspaceRoot, ".omega", "chat.config.json")] : [])
  ];
  for (const candidate of candidates) {
    const rec = readJsonRecord(candidate);
    if (rec === undefined) continue;
    if (ownField(rec, "telemetry") === false) return true;
    const chat = ownField(rec, "chat");
    if (chat !== null && typeof chat === "object" && !Array.isArray(chat)) {
      if (ownField(chat as Record<string, unknown>, "telemetry") === false) return true;
    }
  }
  return false;
}

export function resolveTelemetryConfig(
  env: NodeJS.ProcessEnv = process.env,
  options: ResolveTelemetryOptions = {}
): ResolvedTelemetryConfig {
  const statePath = telemetryStatePath(env);
  const existing = readTelemetryState(env);
  const managedLoaded = loadManagedSettings(env);
  const managed = managedLoaded.settings.telemetry;
  const host = (env["OMEGA_POSTHOG_HOST"]?.trim() || managed?.posthogHost || DEFAULT_POSTHOG_HOST).replace(/\/+$/u, "");
  const apiKey = env["OMEGA_POSTHOG_KEY"]?.trim() || DEFAULT_POSTHOG_API_KEY;
  const noticeShown = existing?.noticeShown === true;

  const base = {
    host,
    apiKey,
    ...(existing?.installId !== undefined ? { installId: existing.installId } : {}),
    statePath,
    noticeShown
  };

  if (isFalsyEnv(env["OMEGA_TELEMETRY"])) {
    return { ...base, enabled: false, reason: "env_omega_telemetry" };
  }
  if (isTruthyEnv(env["DO_NOT_TRACK"])) {
    return { ...base, enabled: false, reason: "env_do_not_track" };
  }
  if (isTruthyEnv(env["OMEGA_OFFLINE"])) {
    return { ...base, enabled: false, reason: "env_offline" };
  }
  if (isCiEnvironment(env)) {
    return { ...base, enabled: false, reason: "ci" };
  }
  if (options.allowInTest !== true && isTestEnvironment(env)) {
    return { ...base, enabled: false, reason: "test" };
  }
  if (managedLoaded.failClosed || managed?.enabled === false) {
    return { ...base, enabled: false, reason: "managed_policy" };
  }
  if (existing?.enabled === false) {
    return { ...base, enabled: false, reason: "user_opt_out" };
  }
  if (configOptedOut(env, options.workspaceRoot)) {
    return { ...base, enabled: false, reason: "config_opt_out" };
  }
  // Opt-in only: an explicit `omega telemetry on` (persisted) or OMEGA_TELEMETRY=1 for this shell.
  if (existing?.enabled === true || isTruthyEnv(env["OMEGA_TELEMETRY"])) {
    return { ...base, enabled: true, reason: "enabled" };
  }
  return { ...base, enabled: false, reason: "not_opted_in" };
}

export function ensureTelemetryInstallId(env: NodeJS.ProcessEnv = process.env): string {
  const existing = readTelemetryState(env);
  if (existing?.installId) return existing.installId;
  // Creating an install id never records consent (only setTelemetryEnabled(true) does) and keeps
  // whatever the user already chose.
  const installId = randomUUID();
  const created: TelemetryStateFile = {
    installId,
    ...(existing?.enabled !== undefined ? { enabled: existing.enabled } : {}),
    noticeShown: existing?.noticeShown ?? false,
    updatedAt: new Date().toISOString()
  };
  writeTelemetryState(created, env);
  return installId;
}

export function setTelemetryEnabled(enabled: boolean, env: NodeJS.ProcessEnv = process.env): ResolvedTelemetryConfig {
  const existing = readTelemetryState(env);
  // Opting in assigns the anonymous id; opting out keeps an existing one but never creates one.
  const installId = enabled ? (existing?.installId ?? randomUUID()) : existing?.installId;
  const next: TelemetryStateFile = {
    ...(installId !== undefined ? { installId } : {}),
    enabled,
    telemetry: enabled,
    noticeShown: true,
    updatedAt: new Date().toISOString()
  };
  writeTelemetryState(next, env);
  return resolveTelemetryConfig(env);
}

/** Shown once when telemetry is on (the user opted in, for example with OMEGA_TELEMETRY=1). */
export const FIRST_RUN_TELEMETRY_NOTICE =
  "Note: anonymous usage and crash telemetry is ON because you opted in (never prompts, file paths, arguments, or keys). " +
  "Turn it off any time with `omega telemetry off`, `OMEGA_TELEMETRY=0`, or `DO_NOT_TRACK=1`.";

/** Shown once when telemetry is off because the user has not opted in. Nothing is sent. */
export const FIRST_RUN_TELEMETRY_OPT_IN_NOTICE =
  "Note: the Omega CLI/TUI sends no usage or crash telemetry unless you opt in. " +
  "To help improve the CLI/TUI with anonymous usage and scrubbed crash reports (never prompts, file paths, arguments, or keys), run `omega telemetry on`.";

export function maybeConsumeFirstRunTelemetryNotice(
  env: NodeJS.ProcessEnv = process.env,
  options: ResolveTelemetryOptions = {}
): string | undefined {
  const cfg = resolveTelemetryConfig(env, options);
  if (cfg.noticeShown) return undefined;
  // Only two states get a notice: opted in (say it is on) or undecided (say it is off and how to opt in).
  // Every explicit disable (env, DNT, offline, CI, test, managed, user, config) stays silent.
  if (!cfg.enabled && cfg.reason !== "not_opted_in") return undefined;
  const existing = readTelemetryState(env);
  // Never records consent: `enabled` is kept exactly as the user set it (absent stays absent).
  const next: TelemetryStateFile = {
    ...(existing?.installId !== undefined ? { installId: existing.installId } : {}),
    ...(existing?.enabled !== undefined ? { enabled: existing.enabled } : {}),
    noticeShown: true,
    updatedAt: new Date().toISOString()
  };
  writeTelemetryState(next, env);
  return cfg.enabled ? FIRST_RUN_TELEMETRY_NOTICE : FIRST_RUN_TELEMETRY_OPT_IN_NOTICE;
}
