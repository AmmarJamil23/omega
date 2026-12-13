/**
 * System-wide and enterprise managed settings layer for Omega CLI & TUI.
 *
 * Precedence: Managed settings > Project settings > User settings > Defaults.
 * Users and project repositories CANNOT override or weaken managed policy keys.
 *
 * Lookup paths (first existing readable file wins):
 *   1. `OMEGA_MANAGED_SETTINGS_PATH` (explicit admin / MDM / test path)
 *   2. OS system managed location:
 *      - Linux:   `/etc/omega/managed-settings.json`
 *      - macOS:   `/Library/Application Support/Omega/managed-settings.json`
 *      - Windows: `%ProgramData%\Omega\managed-settings.json`
 *   3. Server-delivered managed policy cache (`OMEGA_MANAGED_POLICY_CACHE_PATH`, if set)
 */
import { readFileSync, statSync } from "node:fs";
import path from "node:path";
import type { SandboxNetworkPolicy, SandboxShellConfinementMode } from "@omega/core";
import { ownField } from "../own-fields.js";
import type { ChatMcpServerConfig } from "./config.js";
import type { ChatPermissionMode } from "./operator-state.js";

export const MANAGED_SETTINGS_PROTOCOL = "omega-managed-settings/v1";
export const MANAGED_SETTINGS_ENV_VAR = "OMEGA_MANAGED_SETTINGS_PATH";
const MAX_MANAGED_SETTINGS_BYTES = 512 * 1024;
const FORBIDDEN_KEYS = new Set(["__proto__", "constructor", "prototype"]);

export type ManagedLoginMethod = "api-key" | "oauth-browser" | "oauth-device" | "gateway" | "custom";

export interface ManagedToolPolicy {
  readonly allow?: readonly string[];
  readonly deny?: readonly string[];
  readonly ask?: readonly string[];
}

export interface ManagedMcpPolicy {
  readonly allowlist?: readonly string[];
  readonly denylist?: readonly string[];
  readonly allowedTransports?: readonly ("stdio" | "http" | "sse")[];
  readonly allowManagedOnly?: boolean;
  readonly servers?: readonly ChatMcpServerConfig[];
}

export interface ManagedAuthPolicy {
  readonly forceLoginMethod?: ManagedLoginMethod;
  readonly allowedLoginMethods?: readonly ManagedLoginMethod[];
  readonly forceOrgId?: string;
  readonly allowedOrgIds?: readonly string[];
  readonly allowedProviders?: readonly string[];
}

export interface ManagedModelPolicy {
  readonly allowlist?: readonly string[];
  readonly denylist?: readonly string[];
  readonly defaultModel?: string;
}

export interface ManagedModePolicy {
  readonly disableBypassMode?: boolean;
  readonly disableFullAccessMode?: boolean;
  readonly disableAutoMode?: boolean;
  readonly disableAutoEditMode?: boolean;
  readonly allowedModes?: readonly ChatPermissionMode[];
  readonly defaultMode?: ChatPermissionMode;
  readonly defaultProfile?: string;
}

export interface ManagedSandboxPolicy {
  readonly confineShell?: SandboxShellConfinementMode;
  readonly network?: SandboxNetworkPolicy;
  readonly egressAllowlist?: readonly string[];
}

export interface ManagedTelemetryPolicy {
  readonly enabled?: boolean;
  readonly posthogHost?: string;
}

export interface ManagedPermissionProfileSpec {
  readonly description?: string;
  readonly mode: ChatPermissionMode;
  readonly sandboxNetwork?: SandboxNetworkPolicy;
  readonly egressAllowlist?: readonly string[];
  readonly tools?: ManagedToolPolicy;
}

export interface ManagedSettings {
  readonly allowManagedHooksOnly?: boolean;
  readonly disableHooks?: boolean;
  readonly hooks?: Record<string, unknown>;
  readonly tools?: ManagedToolPolicy;
  readonly mcp?: ManagedMcpPolicy;
  readonly auth?: ManagedAuthPolicy;
  readonly models?: ManagedModelPolicy;
  readonly modes?: ManagedModePolicy;
  readonly sandbox?: ManagedSandboxPolicy;
  readonly telemetry?: ManagedTelemetryPolicy;
  readonly defaultPermissionProfile?: string;
  readonly permissionProfiles?: Readonly<Record<string, ManagedPermissionProfileSpec>>;
}

export interface LoadedManagedSettings {
  readonly active: boolean;
  readonly sourcePath?: string;
  readonly settings: ManagedSettings;
  readonly errors: readonly string[];
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function readString(obj: Record<string, unknown>, key: string): string | undefined {
  const v = ownField(obj, key);
  return typeof v === "string" && v.trim().length > 0 ? v.trim() : undefined;
}

function readBool(obj: Record<string, unknown>, key: string): boolean | undefined {
  const v = ownField(obj, key);
  return typeof v === "boolean" ? v : undefined;
}

function readStringArray(obj: Record<string, unknown>, key: string): readonly string[] | undefined {
  const v = ownField(obj, key);
  if (!Array.isArray(v)) return undefined;
  const out: string[] = [];
  for (const item of v) {
    if (typeof item === "string" && item.trim().length > 0) {
      out.push(item.trim());
    }
  }
  return out;
}

/** Normalize user-friendly network policy aliases (`off` -> `none`, `allowlist` -> `egress`). */
export function normalizeSandboxNetworkPolicy(raw: string | undefined): SandboxNetworkPolicy | undefined {
  if (raw === undefined) return undefined;
  const lower = raw.trim().toLowerCase();
  if (lower === "none" || lower === "off") return "none";
  if (lower === "egress" || lower === "allowlist") return "egress";
  if (lower === "full") return "full";
  return undefined;
}

function normalizePermissionMode(raw: unknown): ChatPermissionMode | undefined {
  if (raw === "default" || raw === "auto-edit" || raw === "plan" || raw === "full-access") {
    return raw;
  }
  return undefined;
}

function normalizeLoginMethod(raw: unknown): ManagedLoginMethod | undefined {
  if (
    raw === "api-key" ||
    raw === "oauth-browser" ||
    raw === "oauth-device" ||
    raw === "gateway" ||
    raw === "custom"
  ) {
    return raw;
  }
  return undefined;
}

function normalizeToolPolicy(raw: unknown): ManagedToolPolicy | undefined {
  if (!isPlainObject(raw)) return undefined;
  const allow = readStringArray(raw, "allow");
  const deny = readStringArray(raw, "deny");
  const ask = readStringArray(raw, "ask");
  if (allow === undefined && deny === undefined && ask === undefined) return undefined;
  return {
    ...(allow !== undefined ? { allow } : {}),
    ...(deny !== undefined ? { deny } : {}),
    ...(ask !== undefined ? { ask } : {})
  };
}

/**
 * Simple, linear-time glob matching supporting `*` wildcards (case-insensitive).
 * Never constructs dynamic RegExp from policy input.
 */
export function matchesPolicyPattern(pattern: string, value: string): boolean {
  const p = pattern.trim().toLowerCase();
  const v = value.trim().toLowerCase();
  if (p === "*") return true;
  if (!p.includes("*")) return p === v;
  const parts = p.split("*");
  let cursor = 0;
  for (let i = 0; i < parts.length; i += 1) {
    const part = parts[i]!;
    if (part.length === 0) continue;
    if (i === 0) {
      if (!v.startsWith(part)) return false;
      cursor = part.length;
    } else if (i === parts.length - 1) {
      if (!v.endsWith(part) || v.length - part.length < cursor) return false;
      cursor = v.length;
    } else {
      const idx = v.indexOf(part, cursor);
      if (idx < 0) return false;
      cursor = idx + part.length;
    }
  }
  return true;
}

/** Candidate managed settings paths for the current OS & environment. */
export function managedSettingsCandidatePaths(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform
): readonly string[] {
  const candidates: string[] = [];
  const explicit = ownField(env, "OMEGA_MANAGED_SETTINGS_PATH")?.trim();
  if (explicit !== undefined && explicit.length > 0) {
    candidates.push(path.resolve(explicit));
    return candidates;
  }
  if (platform === "darwin") {
    candidates.push("/Library/Application Support/Omega/managed-settings.json");
  } else if (platform === "win32") {
    const programData = ownField(env, "ProgramData")?.trim() || "C:\\ProgramData";
    candidates.push(path.join(programData, "Omega", "managed-settings.json"));
  } else {
    candidates.push("/etc/omega/managed-settings.json");
  }
  const cachePath = ownField(env, "OMEGA_MANAGED_POLICY_CACHE_PATH")?.trim();
  if (cachePath !== undefined && cachePath.length > 0) {
    candidates.push(path.resolve(cachePath));
  }
  return candidates;
}

function stripForbiddenKeys(raw: string): unknown {
  return JSON.parse(raw, (key, value: unknown) => (FORBIDDEN_KEYS.has(key) ? undefined : value));
}

export function parseManagedSettingsObject(raw: unknown): { readonly settings: ManagedSettings; readonly errors: readonly string[] } {
  const errors: string[] = [];
  if (!isPlainObject(raw)) {
    return { settings: {}, errors: ["Managed settings root must be a JSON object."] };
  }
  const allowManagedHooksOnly = readBool(raw, "allowManagedHooksOnly");
  const disableHooks = readBool(raw, "disableHooks");
  const defaultPermissionProfile = readString(raw, "defaultPermissionProfile");
  const rawHooks = ownField(raw, "hooks");
  const hooks = isPlainObject(rawHooks) ? rawHooks : undefined;

  const tools = normalizeToolPolicy(ownField(raw, "tools"));

  let mcp: ManagedMcpPolicy | undefined;
  const rawMcp = ownField(raw, "mcp");
  if (isPlainObject(rawMcp)) {
    const allowlist = readStringArray(rawMcp, "allowlist");
    const denylist = readStringArray(rawMcp, "denylist");
    const rawTransports = readStringArray(rawMcp, "allowedTransports");
    const allowedTransports = rawTransports?.filter((t): t is "stdio" | "http" | "sse" => t === "stdio" || t === "http" || t === "sse");
    const allowManagedOnly = readBool(rawMcp, "allowManagedOnly");
    const rawServers = ownField(rawMcp, "servers");
    const servers = Array.isArray(rawServers) ? (rawServers.filter((s) => isPlainObject(s)) as unknown as ChatMcpServerConfig[]) : undefined;
    mcp = {
      ...(allowlist !== undefined ? { allowlist } : {}),
      ...(denylist !== undefined ? { denylist } : {}),
      ...(allowedTransports !== undefined ? { allowedTransports } : {}),
      ...(allowManagedOnly !== undefined ? { allowManagedOnly } : {}),
      ...(servers !== undefined ? { servers } : {})
    };
  }

  let auth: ManagedAuthPolicy | undefined;
  const rawAuth = ownField(raw, "auth");
  if (isPlainObject(rawAuth)) {
    const forceLoginMethod = normalizeLoginMethod(ownField(rawAuth, "forceLoginMethod"));
    const rawMethods = (readStringArray(rawAuth, "allowedLoginMethods") ?? readStringArray(rawAuth, "allowedMethods"));
    const allowedLoginMethods = rawMethods
      ?.map((m) => normalizeLoginMethod(m))
      .filter((m): m is ManagedLoginMethod => m !== undefined);
    const forceOrgId = readString(rawAuth, "forceOrgId");
    const allowedOrgIds = (readStringArray(rawAuth, "allowedOrgIds") ?? readStringArray(rawAuth, "allowedOrgs"));
    const allowedProviders = readStringArray(rawAuth, "allowedProviders");
    auth = {
      ...(forceLoginMethod !== undefined ? { forceLoginMethod } : {}),
      ...(allowedLoginMethods !== undefined ? { allowedLoginMethods } : {}),
      ...(forceOrgId !== undefined ? { forceOrgId } : {}),
      ...(allowedOrgIds !== undefined ? { allowedOrgIds } : {}),
      ...(allowedProviders !== undefined ? { allowedProviders } : {})
    };
  }

  let models: ManagedModelPolicy | undefined;
  const rawModels = ownField(raw, "models");
  if (isPlainObject(rawModels)) {
    const allowlist = readStringArray(rawModels, "allowlist");
    const denylist = readStringArray(rawModels, "denylist");
    const defaultModel = readString(rawModels, "defaultModel");
    models = {
      ...(allowlist !== undefined ? { allowlist } : {}),
      ...(denylist !== undefined ? { denylist } : {}),
      ...(defaultModel !== undefined ? { defaultModel } : {})
    };
  }

  let modes: ManagedModePolicy | undefined;
  const rawModes = ownField(raw, "modes");
  if (isPlainObject(rawModes)) {
    const disableBypassMode = readBool(rawModes, "disableBypassMode");
    const disableFullAccessMode = readBool(rawModes, "disableFullAccessMode");
    const disableAutoMode = readBool(rawModes, "disableAutoMode");
    const disableAutoEditMode = readBool(rawModes, "disableAutoEditMode");
    const rawAllowed = readStringArray(rawModes, "allowedModes");
    const allowedModes = rawAllowed
      ?.map((m) => normalizePermissionMode(m))
      .filter((m): m is ChatPermissionMode => m !== undefined);
    const defaultMode = normalizePermissionMode(ownField(rawModes, "defaultMode"));
    const defaultProfile = readString(rawModes, "defaultProfile");
    modes = {
      ...(disableBypassMode !== undefined ? { disableBypassMode } : {}),
      ...(disableFullAccessMode !== undefined ? { disableFullAccessMode } : {}),
      ...(disableAutoMode !== undefined ? { disableAutoMode } : {}),
      ...(disableAutoEditMode !== undefined ? { disableAutoEditMode } : {}),
      ...(allowedModes !== undefined ? { allowedModes } : {}),
      ...(defaultMode !== undefined ? { defaultMode } : {}),
      ...(defaultProfile !== undefined ? { defaultProfile } : {})
    };
  }

  let sandbox: ManagedSandboxPolicy | undefined;
  const rawSandbox = ownField(raw, "sandbox");
  if (isPlainObject(rawSandbox)) {
    const rawConfine = readString(rawSandbox, "confineShell");
    const confineShell: SandboxShellConfinementMode | undefined =
      rawConfine === "auto" || rawConfine === "required" || rawConfine === "off" ? rawConfine : undefined;
    const network = normalizeSandboxNetworkPolicy(readString(rawSandbox, "network"));
    const egressAllowlist = readStringArray(rawSandbox, "egressAllowlist");
    sandbox = {
      ...(confineShell !== undefined ? { confineShell } : {}),
      ...(network !== undefined ? { network } : {}),
      ...(egressAllowlist !== undefined ? { egressAllowlist } : {})
    };
  }

  let telemetry: ManagedTelemetryPolicy | undefined;
  const rawTelemetry = ownField(raw, "telemetry");
  if (isPlainObject(rawTelemetry)) {
    const enabled = readBool(rawTelemetry, "enabled");
    const posthogHost = readString(rawTelemetry, "posthogHost");
    telemetry = {
      ...(enabled !== undefined ? { enabled } : {}),
      ...(posthogHost !== undefined ? { posthogHost } : {})
    };
  }

  let permissionProfiles: Record<string, ManagedPermissionProfileSpec> | undefined;
  const rawProfiles = ownField(raw, "permissionProfiles");
  if (isPlainObject(rawProfiles)) {
    const map: Record<string, ManagedPermissionProfileSpec> = Object.create(null) as Record<string, ManagedPermissionProfileSpec>;
    for (const key of Object.keys(rawProfiles)) {
      const entry = ownField(rawProfiles, key);
      if (!isPlainObject(entry)) continue;
      const mode = normalizePermissionMode(ownField(entry, "mode"));
      if (mode === undefined) {
        errors.push(`Managed permission profile "${key}" has invalid mode.`);
        continue;
      }
      const description = readString(entry, "description");
      const sandboxNetwork = normalizeSandboxNetworkPolicy(readString(entry, "sandboxNetwork"));
      const egressAllowlist = readStringArray(entry, "egressAllowlist");
      const profileTools = normalizeToolPolicy(ownField(entry, "tools"));
      map[key] = {
        ...(description !== undefined ? { description } : {}),
        mode,
        ...(sandboxNetwork !== undefined ? { sandboxNetwork } : {}),
        ...(egressAllowlist !== undefined ? { egressAllowlist } : {}),
        ...(profileTools !== undefined ? { tools: profileTools } : {})
      };
    }
    if (Object.keys(map).length > 0) permissionProfiles = map;
  }

  return {
    settings: {
      ...(allowManagedHooksOnly !== undefined ? { allowManagedHooksOnly } : {}),
      ...(disableHooks !== undefined ? { disableHooks } : {}),
    ...(defaultPermissionProfile !== undefined ? { defaultPermissionProfile } : {}),
      ...(hooks !== undefined ? { hooks } : {}),
      ...(tools !== undefined ? { tools } : {}),
      ...(mcp !== undefined ? { mcp } : {}),
      ...(auth !== undefined ? { auth } : {}),
      ...(models !== undefined ? { models } : {}),
      ...(modes !== undefined ? { modes } : {}),
      ...(sandbox !== undefined ? { sandbox } : {}),
      ...(telemetry !== undefined ? { telemetry } : {}),
      ...(permissionProfiles !== undefined ? { permissionProfiles } : {})
    },
    errors
  };
}

/** Load the active system/enterprise managed settings file, if present. Never throws. */
export function loadManagedSettings(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform
): LoadedManagedSettings {
  const candidates = managedSettingsCandidatePaths(env, platform);
  for (const candidate of candidates) {
    try {
      const st = statSync(candidate);
      if (!st.isFile()) continue;
      if (st.size > MAX_MANAGED_SETTINGS_BYTES) {
        return {
          active: true,
          sourcePath: candidate,
          settings: {},
          errors: [`Managed settings file exceeds ${MAX_MANAGED_SETTINGS_BYTES} bytes.`]
        };
      }
      const raw = readFileSync(candidate, "utf8");
      const parsed = stripForbiddenKeys(raw);
      const { settings, errors } = parseManagedSettingsObject(parsed);
      return { active: true, sourcePath: candidate, settings, errors };
    } catch (error) {
      if ((error as NodeJS.ErrnoException | undefined)?.code === "ENOENT") continue;
      return {
        active: true,
        sourcePath: candidate,
        settings: {},
        errors: [`Failed to load managed settings: ${error instanceof Error ? error.message : String(error)}`]
      };
    }
  }
  return { active: false, settings: {}, errors: [] };
}

export type ManagedPolicyDecision =
  | { readonly decision: "deny"; readonly reason: string }
  | { readonly decision: "ask"; readonly reason: string }
  | { readonly decision: "allow"; readonly reason: string }
  | { readonly decision: "defer" };

/** Evaluate managed tool allow/deny/ask rules. Precedence: deny > ask > allow > defer. */
export function evaluateManagedToolPolicy(
  policy: ManagedToolPolicy | undefined,
  toolName: string,
  commandLine?: string
): ManagedPolicyDecision {
  if (policy === undefined) return { decision: "defer" };
  const targets = commandLine !== undefined && commandLine.trim().length > 0
    ? [toolName, `${toolName}:${commandLine.trim()}`, commandLine.trim()]
    : [toolName];
  const matchesAny = (patterns: readonly string[] | undefined): string | undefined => {
    if (patterns === undefined || patterns.length === 0) return undefined;
    for (const pattern of patterns) {
      if (targets.some((target) => matchesPolicyPattern(pattern, target))) {
        return pattern;
      }
    }
    return undefined;
  };
  const denied = matchesAny(policy.deny);
  if (denied !== undefined) {
    return { decision: "deny", reason: `Tool "${toolName}" is denied by managed policy rule "${denied}".` };
  }
  const asked = matchesAny(policy.ask);
  if (asked !== undefined) {
    return { decision: "ask", reason: `Tool "${toolName}" requires approval by managed policy rule "${asked}".` };
  }
  const allowed = matchesAny(policy.allow);
  if (allowed !== undefined) {
    return { decision: "allow", reason: `Tool "${toolName}" is pre-approved by managed policy rule "${allowed}".` };
  }
  return { decision: "defer" };
}

export interface ManagedMcpFilterResult {
  readonly allowed: readonly ChatMcpServerConfig[];
  readonly blocked: readonly { readonly name: string; readonly reason: string }[];
}

function mcpServerTransport(server: ChatMcpServerConfig): "stdio" | "http" | "sse" {
  const transport: unknown = ownField(server, "transport");
  if (transport === "sse") return "sse";
  if (transport === "http" || transport === "streamable-http") return "http";
  const url = ownField(server, "url");
  if (typeof url === "string" && url.trim().length > 0) return "http";
  return "stdio";
}

/** Apply managed MCP allowlist, denylist, transport restrictions, and allowManagedOnly override. */
export function filterMcpServersByManagedPolicy(
  settings: ManagedSettings,
  userAndProjectServers: readonly ChatMcpServerConfig[]
): ManagedMcpFilterResult {
  const mcp = settings.mcp;
  if (mcp === undefined) {
    return { allowed: userAndProjectServers, blocked: [] };
  }
  const managedServers = mcp.servers ?? [];
  const managedNames = new Set(managedServers.map((s) => s.name.toLowerCase()));
  const allowed: ChatMcpServerConfig[] = [...managedServers];
  const blocked: { readonly name: string; readonly reason: string }[] = [];

  for (const server of userAndProjectServers) {
    if (managedNames.has(server.name.toLowerCase())) {
      // Managed definition wins over user/project server with the same name.
      continue;
    }
    if (mcp.allowManagedOnly === true) {
      blocked.push({ name: server.name, reason: "blocked by managed policy (mcp.allowManagedOnly=true)" });
      continue;
    }
    const transport = mcpServerTransport(server);
    if (mcp.allowedTransports !== undefined && mcp.allowedTransports.length > 0 && !mcp.allowedTransports.includes(transport)) {
      blocked.push({ name: server.name, reason: `transport "${transport}" is not in managed mcp.allowedTransports` });
      continue;
    }
    const rawUrl = ownField(server, "url");
    let urlHost: string | undefined;
    if (typeof rawUrl === "string" && rawUrl.length > 0) {
      try { urlHost = new URL(rawUrl).hostname; } catch { /* ignore */ }
    }
    const matchTargets = [server.name, ...(urlHost !== undefined ? [urlHost] : []), ...(typeof rawUrl === "string" ? [rawUrl] : [])];
    if (mcp.denylist !== undefined && mcp.denylist.some((pat) => matchTargets.some((t) => matchesPolicyPattern(pat, t)))) {
      blocked.push({ name: server.name, reason: "matched managed mcp.denylist" });
      continue;
    }
    if (mcp.allowlist !== undefined && !mcp.allowlist.some((pat) => matchTargets.some((t) => matchesPolicyPattern(pat, t)))) {
      blocked.push({ name: server.name, reason: "not listed in managed mcp.allowlist" });
      continue;
    }
    allowed.push(server);
  }
  return { allowed, blocked };
}

export type ManagedCheckResult =
  | { readonly allowed: true }
  | { readonly allowed: false; readonly reason: string };

/** Enforce managed login method, organization, and provider restrictions. */
export function checkManagedLoginPolicy(
  settings: ManagedSettings,
  attempt: { readonly method?: ManagedLoginMethod; readonly provider?: string; readonly orgId?: string }
): ManagedCheckResult {
  const auth = settings.auth;
  const attemptOrgId = ownField(attempt, "orgId");
  if (auth === undefined) return { allowed: true };
  if (auth.forceLoginMethod !== undefined && attempt.method !== undefined && attempt.method !== auth.forceLoginMethod) {
    return {
      allowed: false,
      reason: `Managed policy requires login method "${auth.forceLoginMethod}" (attempted "${attempt.method}").`
    };
  }
  if (
    auth.allowedLoginMethods !== undefined &&
    auth.allowedLoginMethods.length > 0 &&
    attempt.method !== undefined &&
    !auth.allowedLoginMethods.includes(attempt.method)
  ) {
    return {
      allowed: false,
      reason: `Login method "${attempt.method}" is not allowed by managed policy (allowed: ${auth.allowedLoginMethods.join(", ")}).`
    };
  }
  if (
    auth.allowedProviders !== undefined &&
    auth.allowedProviders.length > 0 &&
    attempt.provider !== undefined &&
    !auth.allowedProviders.some((p) => matchesPolicyPattern(p, attempt.provider!))
  ) {
    return {
      allowed: false,
      reason: `Provider "${attempt.provider}" is not permitted by managed policy (allowed: ${auth.allowedProviders.join(", ")}).`
    };
  }
  if (auth.forceOrgId !== undefined && attemptOrgId !== undefined && attemptOrgId !== auth.forceOrgId) {
    return {
      allowed: false,
      reason: `Managed policy restricts sign-in to organization "${auth.forceOrgId}" (attempted "${attemptOrgId}").`
    };
  }
  if (
    auth.allowedOrgIds !== undefined &&
    auth.allowedOrgIds.length > 0 &&
    attemptOrgId !== undefined &&
    !auth.allowedOrgIds.includes(attemptOrgId)
  ) {
    return {
      allowed: false,
      reason: `Organization "${attemptOrgId}" is not in managed allowedOrgIds (${auth.allowedOrgIds.join(", ")}).`
    };
  }
  return { allowed: true };
}

/** Enforce managed model allowlist and denylist. */
export function checkManagedModelPolicy(
  settings: ManagedSettings,
  modelId: string,
  providerId?: string
): ManagedCheckResult {
  const models = settings.models;
  if (models === undefined) return { allowed: true };
  const candidates = providerId !== undefined && providerId.length > 0 && !modelId.includes("/")
    ? [modelId, `${providerId}/${modelId}`]
    : [modelId];
  if (models.denylist !== undefined && models.denylist.some((pat) => candidates.some((c) => matchesPolicyPattern(pat, c)))) {
    return {
      allowed: false,
      reason: `Model "${modelId}" is blocked by managed policy (models.denylist).`
    };
  }
  if (models.allowlist !== undefined && models.allowlist.length > 0) {
    const matched = models.allowlist.some((pat) => candidates.some((c) => matchesPolicyPattern(pat, c)));
    if (!matched) {
      return {
        allowed: false,
        reason: `Model "${modelId}" is not permitted by managed policy (allowed models: ${models.allowlist.join(", ")}).`
      };
    }
  }
  return { allowed: true };
}

/** Enforce managed permission mode locks (e.g. disableBypassMode / disableAutoMode / allowedModes). */
export function checkManagedModePolicy(
  settings: ManagedSettings,
  targetMode: ChatPermissionMode
): ManagedCheckResult {
  const modes = settings.modes;
  if (modes === undefined) return { allowed: true };
  if ((modes.disableBypassMode === true || modes.disableFullAccessMode === true) && targetMode === "full-access") {
    return {
      allowed: false,
      reason: 'Permission mode "full-access" (bypass) is disabled by managed policy.'
    };
  }
  if ((modes.disableAutoMode === true || modes.disableAutoEditMode === true) && targetMode === "auto-edit") {
    return {
      allowed: false,
      reason: 'Permission mode "auto-edit" (auto) is disabled by managed policy.'
    };
  }
  if (modes.allowedModes !== undefined && modes.allowedModes.length > 0 && !modes.allowedModes.includes(targetMode)) {
    return {
      allowed: false,
      reason: `Permission mode "${targetMode}" is not permitted by managed policy (allowed: ${modes.allowedModes.join(", ")}).`
    };
  }
  return { allowed: true };
}
