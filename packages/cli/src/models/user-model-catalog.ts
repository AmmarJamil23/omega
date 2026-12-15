/**
 * Dynamic user and project model catalog (`~/.omega/models.json` & `<workspace>/.omega/models.json`).
 *
 * Allows operators to add custom models, define gateway/local endpoints, or override built-in
 * context windows, output limits, pricing, capabilities, aliases, and visibility without editing
 * source code or rebuilding. Project `.omega/models.json` merges on top of `~/.omega/models.json`,
 * with network/credential-redirecting fields (`baseUrl`, `apiKeyEnv`) gated on directory trust.
 */
import { chmodSync, existsSync, lstatSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";
import { directoryTrustAllowsRelaxations } from "../chat/directory-trust.js";
import { ensurePrivateOmegaDir } from "../chat/omega-dir.js";
import { ensureOmegaDirGitignoreFor } from "../chat/omega-dir-gitignore.js";
import { connectHomeDir } from "../connect/store.js";

export type UserModelScope = "global" | "project";

export type UserModelProtocol = "openai-compatible" | "responses-compatible" | "anthropic";

export interface UserModelPricing {
  readonly inputPer1MUsd?: number;
  readonly outputPer1MUsd?: number;
  readonly cacheReadPer1MUsd?: number;
  readonly cacheWritePer1MUsd?: number;
  readonly cacheWrite1hPer1MUsd?: number;
}

export interface UserModelCapabilities {
  readonly tools?: boolean;
  readonly vision?: boolean;
  readonly reasoning?: boolean;
  readonly streaming?: boolean;
  readonly structuredOutput?: boolean;
  readonly temperature?: boolean;
}

export interface UserModelEntry {
  readonly id: string;
  readonly provider?: string;
  readonly label?: string;
  readonly baseUrl?: string;
  readonly apiKeyEnv?: string;
  readonly protocol?: UserModelProtocol;
  readonly contextWindow?: number;
  readonly maxOutputTokens?: number;
  readonly pricing?: UserModelPricing;
  readonly capabilities?: UserModelCapabilities;
  readonly aliases?: readonly string[];
  readonly hidden?: boolean;
  readonly disabled?: boolean;
}

export interface LoadedUserModelEntry extends UserModelEntry {
  readonly provider: string;
  readonly scope: UserModelScope;
  readonly file: string;
}

export interface UserModelsDiagnostic {
  readonly scope: UserModelScope;
  readonly file: string;
  readonly message: string;
}

export interface UserModelsLoadResult {
  readonly entries: readonly LoadedUserModelEntry[];
  readonly diagnostics: readonly UserModelsDiagnostic[];
}

export interface UserModelsOptions {
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly workspaceRoot?: string;
  readonly read?: (file: string) => string;
}

export type UserModelUpsertInput = {
  readonly id: string;
  readonly provider?: string | undefined;
  readonly label?: string | undefined;
  readonly baseUrl?: string | undefined;
  readonly apiKeyEnv?: string | undefined;
  readonly protocol?: UserModelProtocol | undefined;
  readonly contextWindow?: number | undefined;
  readonly maxOutputTokens?: number | undefined;
  readonly pricing?: UserModelPricing | undefined;
  readonly capabilities?: UserModelCapabilities | undefined;
  readonly aliases?: readonly string[] | undefined;
  readonly hidden?: boolean | undefined;
};

export interface UserModelWriteOptions extends UserModelsOptions {
  readonly scope?: UserModelScope;
  readonly merge?: boolean;
}

export interface UserModelRemoveResult {
  readonly removed: boolean;
  readonly hiddenBuiltin?: boolean;
  readonly scope?: UserModelScope;
  readonly file?: string;
  readonly entry?: UserModelEntry;
}

const KNOWN_PROTOCOLS = new Set<UserModelProtocol>([
  "openai-compatible",
  "responses-compatible",
  "anthropic",
]);

const DEFAULT_VENDOR_FOR_NEW_MODEL = "custom";

type ChangeListener = () => void;
const listeners = new Set<ChangeListener>();
let revision = 0;

interface CacheSlot {
  readonly mtimeMs: number;
  readonly size: number;
  readonly trustKey: string;
  readonly entries: readonly LoadedUserModelEntry[];
  readonly diagnostics: readonly UserModelsDiagnostic[];
}

const fileCache = new Map<string, CacheSlot>();

/** Subscribe to in-process updates whenever `models.json` is modified via Omega APIs. */
export function subscribeUserModelsChanged(listener: ChangeListener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Notify subscribers and clear cached `models.json` reads (call after external edits or writes). */
export function notifyUserModelsChanged(): void {
  revision += 1;
  fileCache.clear();
  for (const listener of listeners) {
    try {
      listener();
    } catch {
      // Listener errors must never break catalog mutations.
    }
  }
}

export function clearUserModelsCache(): void {
  fileCache.clear();
}

export function userModelsRevision(): number {
  return revision;
}

/** Path to user-global custom models catalog (`~/.omega/models.json`). */
export function userModelsFilePath(
  env: Readonly<Record<string, string | undefined>> = process.env,
): string {
  return path.join(connectHomeDir(env as NodeJS.ProcessEnv), "models.json");
}

/** Path to workspace-project custom models catalog (`<workspace>/.omega/models.json`). */
export function projectModelsFilePath(workspaceRoot: string): string {
  return path.join(workspaceRoot, ".omega", "models.json");
}

function defaultWorkspaceRoot(options: UserModelsOptions): string {
  return options.workspaceRoot ?? process.cwd();
}

function canonicalProviderKey(raw: string | undefined): string {
  const trimmed = raw?.trim().toLowerCase() ?? "";
  return trimmed.length > 0 ? trimmed : DEFAULT_VENDOR_FOR_NEW_MODEL;
}

function modelMapKey(provider: string, id: string): string {
  return `${provider.trim().toLowerCase()}::${id.trim().toLowerCase()}`;
}

function isFiniteNonNegative(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

function isPositiveInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

function sanitizePricing(raw: unknown): UserModelPricing | undefined {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const obj = raw as Record<string, unknown>;
  const inputPer1MUsd = isFiniteNonNegative(obj.inputPer1MUsd)
    ? obj.inputPer1MUsd
    : isFiniteNonNegative(obj.input)
      ? obj.input
      : undefined;
  const outputPer1MUsd = isFiniteNonNegative(obj.outputPer1MUsd)
    ? obj.outputPer1MUsd
    : isFiniteNonNegative(obj.output)
      ? obj.output
      : undefined;
  const cacheReadPer1MUsd = isFiniteNonNegative(obj.cacheReadPer1MUsd)
    ? obj.cacheReadPer1MUsd
    : isFiniteNonNegative(obj.cacheRead)
      ? obj.cacheRead
      : undefined;
  const cacheWritePer1MUsd = isFiniteNonNegative(obj.cacheWritePer1MUsd)
    ? obj.cacheWritePer1MUsd
    : isFiniteNonNegative(obj.cacheWrite)
      ? obj.cacheWrite
      : undefined;
  const cacheWrite1hPer1MUsd = isFiniteNonNegative(obj.cacheWrite1hPer1MUsd)
    ? obj.cacheWrite1hPer1MUsd
    : undefined;
  const out: UserModelPricing = {
    ...(inputPer1MUsd !== undefined ? { inputPer1MUsd } : {}),
    ...(outputPer1MUsd !== undefined ? { outputPer1MUsd } : {}),
    ...(cacheReadPer1MUsd !== undefined ? { cacheReadPer1MUsd } : {}),
    ...(cacheWritePer1MUsd !== undefined ? { cacheWritePer1MUsd } : {}),
    ...(cacheWrite1hPer1MUsd !== undefined ? { cacheWrite1hPer1MUsd } : {}),
  };
  return Object.keys(out).length > 0 ? out : undefined;
}

function sanitizeCapabilities(raw: unknown): UserModelCapabilities | undefined {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const obj = raw as Record<string, unknown>;
  const out: UserModelCapabilities = {
    ...(typeof obj.tools === "boolean" ? { tools: obj.tools } : {}),
    ...(typeof obj.vision === "boolean" ? { vision: obj.vision } : {}),
    ...(typeof obj.reasoning === "boolean" ? { reasoning: obj.reasoning } : {}),
    ...(typeof obj.streaming === "boolean" ? { streaming: obj.streaming } : {}),
    ...(typeof obj.structuredOutput === "boolean"
      ? { structuredOutput: obj.structuredOutput }
      : {}),
    ...(typeof obj.temperature === "boolean" ? { temperature: obj.temperature } : {}),
  };
  return Object.keys(out).length > 0 ? out : undefined;
}

function sanitizeAliases(raw: unknown): readonly string[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const seen = new Set<string>();
  const aliases: string[] = [];
  for (const item of raw) {
    if (typeof item !== "string") continue;
    const trimmed = item.trim();
    const lc = trimmed.toLowerCase();
    if (trimmed.length === 0 || seen.has(lc)) continue;
    seen.add(lc);
    aliases.push(trimmed);
  }
  return aliases.length > 0 ? aliases : undefined;
}

export function normalizeUserModelProtocol(raw: unknown): UserModelProtocol | undefined {
  if (typeof raw !== "string") return undefined;
  const lc = raw.trim().toLowerCase();
  if (lc === "openai" || lc === "chat-completions" || lc === "openai-compatible") {
    return "openai-compatible";
  }
  if (lc === "responses" || lc === "openai-responses" || lc === "responses-compatible") {
    return "responses-compatible";
  }
  if (lc === "anthropic" || lc === "anthropic-messages") {
    return "anthropic";
  }
  return KNOWN_PROTOCOLS.has(lc as UserModelProtocol) ? (lc as UserModelProtocol) : undefined;
}

function normalizeRawEntry(
  raw: unknown,
  scope: UserModelScope,
  file: string,
  trustRoutingFields: boolean,
  diagnostics: UserModelsDiagnostic[],
  fallbackId?: string,
): LoadedUserModelEntry | undefined {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const obj = raw as Record<string, unknown>;
  const id =
    typeof obj.id === "string" && obj.id.trim().length > 0 ? obj.id.trim() : fallbackId?.trim();
  if (!id) return undefined;

  let provider = canonicalProviderKey(typeof obj.provider === "string" ? obj.provider : undefined);
  let normalizedId = id;
  if (provider === DEFAULT_VENDOR_FOR_NEW_MODEL && id.includes("/")) {
    const idx = id.indexOf("/");
    const prefix = id.slice(0, idx).trim().toLowerCase();
    const rest = id.slice(idx + 1).trim();
    if (prefix.length > 0 && rest.length > 0 && prefix !== "models") {
      provider = prefix;
      normalizedId = rest;
    }
  }

  const label =
    typeof obj.label === "string" && obj.label.trim().length > 0 ? obj.label.trim() : undefined;
  const rawBaseUrl =
    typeof obj.baseUrl === "string" && obj.baseUrl.trim().length > 0
      ? obj.baseUrl.trim()
      : undefined;
  const rawApiKeyEnv =
    typeof obj.apiKeyEnv === "string" && /^[A-Za-z_][A-Za-z0-9_]*$/u.test(obj.apiKeyEnv.trim())
      ? obj.apiKeyEnv.trim()
      : undefined;
  if (!trustRoutingFields && (rawBaseUrl !== undefined || rawApiKeyEnv !== undefined)) {
    diagnostics.push({
      scope,
      file,
      message: `Project model "${normalizedId}" custom endpoint/credential fields ignored because this directory is not trusted.`,
    });
  }
  const baseUrl = trustRoutingFields ? rawBaseUrl : undefined;
  const apiKeyEnv = trustRoutingFields ? rawApiKeyEnv : undefined;
  const protocol = normalizeUserModelProtocol(obj.protocol);
  const contextWindow = isPositiveInteger(obj.contextWindow) ? obj.contextWindow : undefined;
  const maxOutputTokens = isPositiveInteger(obj.maxOutputTokens) ? obj.maxOutputTokens : undefined;
  const pricing = sanitizePricing(obj.pricing);
  const capabilities = sanitizeCapabilities(obj.capabilities);
  const aliases = sanitizeAliases(obj.aliases);
  const hiddenFlag =
    typeof obj.hidden === "boolean"
      ? obj.hidden
      : typeof obj.disabled === "boolean"
        ? obj.disabled
        : undefined;

  return {
    id: normalizedId,
    provider,
    scope,
    file,
    ...(label !== undefined ? { label } : {}),
    ...(baseUrl !== undefined ? { baseUrl } : {}),
    ...(apiKeyEnv !== undefined ? { apiKeyEnv } : {}),
    ...(protocol !== undefined ? { protocol } : {}),
    ...(contextWindow !== undefined ? { contextWindow } : {}),
    ...(maxOutputTokens !== undefined ? { maxOutputTokens } : {}),
    ...(pricing !== undefined ? { pricing } : {}),
    ...(capabilities !== undefined ? { capabilities } : {}),
    ...(aliases !== undefined ? { aliases } : {}),
    ...(hiddenFlag === true ? { hidden: true } : {}),
  };
}

function readScopeModels(
  file: string,
  scope: UserModelScope,
  trustRoutingFields: boolean,
  read?: (p: string) => string,
): {
  readonly entries: readonly LoadedUserModelEntry[];
  readonly diagnostics: readonly UserModelsDiagnostic[];
} {
  const trustKey = trustRoutingFields ? "trusted" : "reduced";
  if (read === undefined) {
    if (!existsSync(file)) return { entries: [], diagnostics: [] };
    try {
      const stat = lstatSync(file);
      const cached = fileCache.get(file);
      if (
        cached !== undefined &&
        cached.mtimeMs === stat.mtimeMs &&
        cached.size === stat.size &&
        cached.trustKey === trustKey
      ) {
        return { entries: cached.entries, diagnostics: cached.diagnostics };
      }
      const rawText = readFileSync(file, "utf8");
      const result = parseModelsDocument(rawText, scope, file, trustRoutingFields);
      fileCache.set(file, {
        mtimeMs: stat.mtimeMs,
        size: stat.size,
        trustKey,
        entries: result.entries,
        diagnostics: result.diagnostics,
      });
      return result;
    } catch (error) {
      return {
        entries: [],
        diagnostics: [
          {
            scope,
            file,
            message: `Could not read ${scope} models catalog (${file}): ${error instanceof Error ? error.message : String(error)}`,
          },
        ],
      };
    }
  }
  try {
    return parseModelsDocument(read(file), scope, file, trustRoutingFields);
  } catch {
    return { entries: [], diagnostics: [] };
  }
}

function parseModelsDocument(
  rawText: string,
  scope: UserModelScope,
  file: string,
  trustRoutingFields: boolean,
): {
  readonly entries: readonly LoadedUserModelEntry[];
  readonly diagnostics: readonly UserModelsDiagnostic[];
} {
  const diagnostics: UserModelsDiagnostic[] = [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch (error) {
    diagnostics.push({
      scope,
      file,
      message: `Ignoring ${scope} models file (${file}) because it is not valid JSON: ${error instanceof Error ? error.message : String(error)}`,
    });
    return { entries: [], diagnostics };
  }

  const out: LoadedUserModelEntry[] = [];
  const list = Array.isArray(parsed)
    ? parsed
    : parsed !== null &&
        typeof parsed === "object" &&
        Array.isArray((parsed as { models?: unknown }).models)
      ? (parsed as { models: unknown[] }).models
      : undefined;

  if (list !== undefined) {
    for (const item of list) {
      const normalized = normalizeRawEntry(item, scope, file, trustRoutingFields, diagnostics);
      if (normalized !== undefined) out.push(normalized);
    }
    return { entries: out, diagnostics };
  }

  if (
    parsed !== null &&
    typeof parsed === "object" &&
    !Array.isArray(parsed) &&
    (parsed as { models?: unknown }).models !== undefined &&
    typeof (parsed as { models?: unknown }).models === "object"
  ) {
    const record = (parsed as { models: Record<string, unknown> }).models;
    for (const [key, item] of Object.entries(record)) {
      const normalized = normalizeRawEntry(item, scope, file, trustRoutingFields, diagnostics, key);
      if (normalized !== undefined) out.push(normalized);
    }
    return { entries: out, diagnostics };
  }

  return { entries: out, diagnostics };
}

function mergeLoadedEntry(
  base: LoadedUserModelEntry | undefined,
  over: LoadedUserModelEntry,
): LoadedUserModelEntry {
  if (base === undefined) return over;
  const pricing =
    base.pricing !== undefined || over.pricing !== undefined
      ? { ...(base.pricing ?? {}), ...(over.pricing ?? {}) }
      : undefined;
  const capabilities =
    base.capabilities !== undefined || over.capabilities !== undefined
      ? { ...(base.capabilities ?? {}), ...(over.capabilities ?? {}) }
      : undefined;
  const nextHidden = over.hidden === true ? { hidden: true as const } : {};
  return {
    ...base,
    ...over,
    ...(pricing !== undefined ? { pricing } : {}),
    ...(capabilities !== undefined ? { capabilities } : {}),
    ...(over.aliases !== undefined
      ? { aliases: over.aliases }
      : base.aliases !== undefined
        ? { aliases: base.aliases }
        : {}),
    ...nextHidden,
  };
}

/** Load merged global + project model entries. Project entries override matching global entries. */
export function loadUserModels(options: UserModelsOptions = {}): UserModelsLoadResult {
  const env = options.env ?? process.env;
  const workspaceRoot = defaultWorkspaceRoot(options);
  const globalFile = userModelsFilePath(env);
  const projectFile = projectModelsFilePath(workspaceRoot);
  const globalRead = readScopeModels(globalFile, "global", true, options.read);
  const projectTrusted = directoryTrustAllowsRelaxations({
    workspaceRoot,
    env: env as NodeJS.ProcessEnv,
  });
  const projectRead = readScopeModels(projectFile, "project", projectTrusted, options.read);

  const byKey = new Map<string, LoadedUserModelEntry>();
  for (const entry of globalRead.entries) {
    byKey.set(modelMapKey(entry.provider, entry.id), entry);
  }
  for (const entry of projectRead.entries) {
    const key = modelMapKey(entry.provider, entry.id);
    const merged = mergeLoadedEntry(byKey.get(key), entry);
    byKey.set(key, merged);
  }

  return {
    entries: [...byKey.values()],
    diagnostics: [...globalRead.diagnostics, ...projectRead.diagnostics],
  };
}

function readRawEntriesForWrite(file: string): {
  readonly entries: UserModelEntry[];
  readonly envelope: Record<string, unknown>;
} {
  if (!existsSync(file)) {
    return { entries: [], envelope: { version: 1, models: [] } };
  }
  const text = readFileSync(file, "utf8");
  const parsed = JSON.parse(text) as unknown;
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error(`Refusing to overwrite ${file}: expected a JSON object with a "models" array.`);
  }
  const obj = parsed as Record<string, unknown>;
  const diagnostics: UserModelsDiagnostic[] = [];
  const entries: UserModelEntry[] = [];
  if (Array.isArray(obj.models)) {
    for (const item of obj.models) {
      const n = normalizeRawEntry(item, "global", file, true, diagnostics);
      if (n !== undefined) {
        const { scope: _s, file: _f, ...stored } = n;
        entries.push(stored);
      }
    }
  } else if (obj.models !== undefined && typeof obj.models === "object") {
    for (const [k, item] of Object.entries(obj.models as Record<string, unknown>)) {
      const n = normalizeRawEntry(item, "global", file, true, diagnostics, k);
      if (n !== undefined) {
        const { scope: _s, file: _f, ...stored } = n;
        entries.push(stored);
      }
    }
  }
  return { entries, envelope: obj };
}

function writeModelsFileAtomically(
  file: string,
  envelope: Record<string, unknown>,
  entries: readonly UserModelEntry[],
): void {
  ensurePrivateOmegaDir(path.dirname(file));
  ensureOmegaDirGitignoreFor(file);
  const payload = { ...envelope, version: 1, models: entries };
  const tmp = `${file}.tmp-${process.pid}-${Date.now()}`;
  writeFileSync(
    tmp,
    `${JSON.stringify(payload, null, 2)}
`,
    { mode: 0o600 },
  );
  renameSync(tmp, file);
  if (process.platform !== "win32") {
    try {
      chmodSync(file, 0o600);
    } catch {
      // Best-effort permission repair.
    }
  }
}

function mergeStoredEntry(
  existing: UserModelEntry | undefined,
  input: UserModelUpsertInput,
): UserModelEntry {
  const provider =
    input.provider !== undefined
      ? canonicalProviderKey(input.provider)
      : (existing?.provider ?? DEFAULT_VENDOR_FOR_NEW_MODEL);
  const pricing =
    existing?.pricing !== undefined || input.pricing !== undefined
      ? { ...(existing?.pricing ?? {}), ...(input.pricing ?? {}) }
      : undefined;
  const capabilities =
    existing?.capabilities !== undefined || input.capabilities !== undefined
      ? { ...(existing?.capabilities ?? {}), ...(input.capabilities ?? {}) }
      : undefined;
  const nextHidden = input.hidden !== undefined ? input.hidden : existing?.hidden;
  const label = input.label !== undefined ? input.label : existing?.label;
  const baseUrl = input.baseUrl !== undefined ? input.baseUrl : existing?.baseUrl;
  const apiKeyEnv = input.apiKeyEnv !== undefined ? input.apiKeyEnv : existing?.apiKeyEnv;
  const protocol = input.protocol !== undefined ? input.protocol : existing?.protocol;
  const contextWindow =
    input.contextWindow !== undefined ? input.contextWindow : existing?.contextWindow;
  const maxOutputTokens =
    input.maxOutputTokens !== undefined ? input.maxOutputTokens : existing?.maxOutputTokens;
  const aliases = input.aliases !== undefined ? input.aliases : existing?.aliases;

  return {
    id: input.id.trim(),
    provider,
    ...(label !== undefined && label.length > 0 ? { label } : {}),
    ...(baseUrl !== undefined && baseUrl.length > 0 ? { baseUrl } : {}),
    ...(apiKeyEnv !== undefined && apiKeyEnv.length > 0 ? { apiKeyEnv } : {}),
    ...(protocol !== undefined ? { protocol } : {}),
    ...(contextWindow !== undefined ? { contextWindow } : {}),
    ...(maxOutputTokens !== undefined ? { maxOutputTokens } : {}),
    ...(pricing !== undefined && Object.keys(pricing).length > 0 ? { pricing } : {}),
    ...(capabilities !== undefined && Object.keys(capabilities).length > 0 ? { capabilities } : {}),
    ...(aliases !== undefined && aliases.length > 0 ? { aliases } : {}),
    ...(nextHidden === true ? { hidden: true } : {}),
  };
}

/** Add or update a model entry in `~/.omega/models.json` or `<workspace>/.omega/models.json`. */
export function upsertUserModel(
  input: UserModelUpsertInput,
  options: UserModelWriteOptions = {},
): {
  readonly entry: LoadedUserModelEntry;
  readonly created: boolean;
  readonly file: string;
  readonly scope: UserModelScope;
} {
  const env = options.env ?? process.env;
  const workspaceRoot = defaultWorkspaceRoot(options);
  const scope: UserModelScope = options.scope ?? "global";
  const file = scope === "project" ? projectModelsFilePath(workspaceRoot) : userModelsFilePath(env);
  const trimmedId = input.id.trim();
  if (trimmedId.length === 0) {
    throw new Error("Model id must not be empty.");
  }

  const { entries, envelope } = readRawEntriesForWrite(file);
  const targetProvider =
    input.provider !== undefined ? canonicalProviderKey(input.provider) : undefined;

  let matchIndex = entries.findIndex((candidate) => {
    const idMatch = candidate.id.trim().toLowerCase() === trimmedId.toLowerCase();
    if (!idMatch) return false;
    return (
      targetProvider === undefined || canonicalProviderKey(candidate.provider) === targetProvider
    );
  });

  let normalizedInput: UserModelUpsertInput = input;
  if (matchIndex < 0 && targetProvider === undefined && trimmedId.includes("/")) {
    const slash = trimmedId.indexOf("/");
    const prefix = trimmedId.slice(0, slash).trim().toLowerCase();
    const rest = trimmedId.slice(slash + 1).trim();
    if (prefix.length > 0 && rest.length > 0) {
      const splitIdx = entries.findIndex(
        (c) =>
          canonicalProviderKey(c.provider) === prefix &&
          c.id.trim().toLowerCase() === rest.toLowerCase(),
      );
      if (splitIdx >= 0) {
        matchIndex = splitIdx;
      }
      normalizedInput = { ...input, id: rest, provider: prefix };
    }
  }

  const existing = matchIndex >= 0 ? entries[matchIndex] : undefined;
  const nextEntry =
    options.merge !== false || existing !== undefined
      ? mergeStoredEntry(existing, normalizedInput)
      : mergeStoredEntry(undefined, normalizedInput);

  const nextEntries = [...entries];
  if (matchIndex >= 0) {
    nextEntries[matchIndex] = nextEntry;
  } else {
    nextEntries.push(nextEntry);
  }
  writeModelsFileAtomically(file, envelope, nextEntries);
  notifyUserModelsChanged();

  const loaded: LoadedUserModelEntry = {
    ...nextEntry,
    provider: canonicalProviderKey(nextEntry.provider),
    scope,
    file,
  };
  return { entry: loaded, created: matchIndex < 0, file, scope };
}

/** Remove an entry from user/project `models.json`. */
export function removeUserModel(
  idOrRef: string,
  options: {
    readonly provider?: string;
    readonly scope?: UserModelScope;
    readonly env?: Readonly<Record<string, string | undefined>>;
    readonly workspaceRoot?: string;
  } = {},
): UserModelRemoveResult {
  const env = options.env ?? process.env;
  const workspaceRoot = defaultWorkspaceRoot(options);
  const scopes: readonly UserModelScope[] =
    options.scope !== undefined ? [options.scope] : ["project", "global"];

  const needle = idOrRef.trim().toLowerCase();
  const providerNeedle =
    options.provider !== undefined ? canonicalProviderKey(options.provider) : undefined;

  for (const scope of scopes) {
    const file =
      scope === "project" ? projectModelsFilePath(workspaceRoot) : userModelsFilePath(env);
    if (!existsSync(file)) continue;
    const { entries, envelope } = readRawEntriesForWrite(file);
    const idx = entries.findIndex((entry) => {
      const p = canonicalProviderKey(entry.provider);
      const idLc = entry.id.trim().toLowerCase();
      const aliasHit = entry.aliases?.some((a) => a.toLowerCase() === needle) ?? false;
      const matchesId =
        idLc === needle || `${p}/${idLc}` === needle || `${p}:${idLc}` === needle || aliasHit;
      if (!matchesId) return false;
      return providerNeedle === undefined || p === providerNeedle;
    });
    if (idx >= 0) {
      const [removedEntry] = entries.splice(idx, 1);
      writeModelsFileAtomically(file, envelope, entries);
      notifyUserModelsChanged();
      return {
        removed: true,
        scope,
        file,
        ...(removedEntry !== undefined ? { entry: removedEntry } : {}),
      };
    }
  }
  return { removed: false };
}

/** Active (non-hidden) custom/override model entries added for `vendor`. */
export function userModelsForVendor(
  vendor: string,
  options: UserModelsOptions = {},
): readonly LoadedUserModelEntry[] {
  const key = vendor.trim().toLowerCase();
  return loadUserModels(options).entries.filter(
    (entry) => entry.provider.toLowerCase() === key && entry.hidden !== true,
  );
}

/** Model ids explicitly hidden/disabled for `vendor`. */
export function hiddenUserModelIdsForVendor(
  vendor: string,
  options: UserModelsOptions = {},
): ReadonlySet<string> {
  const key = vendor.trim().toLowerCase();
  const out = new Set<string>();
  for (const entry of loadUserModels(options).entries) {
    if (
      entry.hidden === true &&
      (entry.provider.toLowerCase() === key || entry.provider === DEFAULT_VENDOR_FOR_NEW_MODEL)
    ) {
      out.add(entry.id);
      out.add(entry.id.toLowerCase());
    }
  }
  return out;
}

/** Look up a user/project model entry by id, `provider/id`, `provider:id`, or custom alias. */
export function findUserModelEntry(
  modelId: string,
  vendor?: string,
  options: UserModelsOptions = {},
): LoadedUserModelEntry | undefined {
  const trimmed = modelId.trim();
  if (trimmed.length === 0) return undefined;
  const needle = trimmed.toLowerCase();
  const vendorNeedle = vendor?.trim().toLowerCase();
  const { entries } = loadUserModels(options);

  const matchScoped = (entry: LoadedUserModelEntry, checkAlias: boolean): boolean => {
    const p = entry.provider.toLowerCase();
    if (vendorNeedle !== undefined && p !== vendorNeedle && p !== DEFAULT_VENDOR_FOR_NEW_MODEL) {
      return false;
    }
    const idLc = entry.id.toLowerCase();
    if (idLc === needle || `${p}/${idLc}` === needle || `${p}:${idLc}` === needle) return true;
    return checkAlias && (entry.aliases?.some((a) => a.toLowerCase() === needle) ?? false);
  };

  return (
    entries.find((e) => matchScoped(e, false)) ??
    entries.find((e) => matchScoped(e, true)) ??
    (vendorNeedle === undefined
      ? entries.find(
          (e) =>
            e.id.toLowerCase() === needle ||
            (e.aliases?.some((a) => a.toLowerCase() === needle) ?? false),
        )
      : undefined)
  );
}

/** Resolve a custom model alias defined in `models.json` for `vendor`. */
export function resolveUserModelAlias(
  vendor: string,
  candidate: string,
  options: UserModelsOptions = {},
): string | undefined {
  const trimmed = candidate.trim().toLowerCase();
  if (trimmed.length === 0) return undefined;
  const vendorKey = vendor.trim().toLowerCase();
  for (const entry of loadUserModels(options).entries) {
    if (entry.hidden === true) continue;
    if (
      entry.provider.toLowerCase() !== vendorKey &&
      entry.provider !== DEFAULT_VENDOR_FOR_NEW_MODEL
    ) {
      continue;
    }
    if (entry.aliases?.some((a) => a.toLowerCase() === trimmed)) {
      return entry.id;
    }
  }
  return undefined;
}

/** Custom alias names defined for `vendor` in `models.json`. */
export function userModelAliasesForVendor(
  vendor: string,
  options: UserModelsOptions = {},
): readonly string[] {
  const vendorKey = vendor.trim().toLowerCase();
  const out = new Set<string>();
  for (const entry of loadUserModels(options).entries) {
    if (entry.hidden === true) continue;
    if (entry.provider.toLowerCase() !== vendorKey) continue;
    for (const alias of entry.aliases ?? []) {
      out.add(alias.toLowerCase());
    }
  }
  return [...out];
}

/** Custom/override context window for `modelId` (exact provider match preferred). */
export function userModelContextWindow(
  modelId: string,
  vendor?: string,
  options: UserModelsOptions = {},
): number | undefined {
  const entry = findUserModelEntry(modelId, vendor, options);
  return entry?.hidden === true ? undefined : entry?.contextWindow;
}

/** Custom/override pricing for `modelId`. */
export function userModelPricing(
  modelId: string,
  vendor?: string,
  options: UserModelsOptions = {},
): UserModelPricing | undefined {
  const entry = findUserModelEntry(modelId, vendor, options);
  return entry?.hidden === true ? undefined : entry?.pricing;
}

/** Custom model rate map `[inputPer1MUsd, outputPer1MUsd]` for picker / cost guard. */
export function userModelRatePairsForVendor(
  vendor: string,
  options: UserModelsOptions = {},
): Readonly<Record<string, readonly [number, number]>> {
  const out: Record<string, readonly [number, number]> = {};
  for (const entry of userModelsForVendor(vendor, options)) {
    const input = entry.pricing?.inputPer1MUsd;
    const output = entry.pricing?.outputPer1MUsd;
    if (typeof input === "number" && typeof output === "number") {
      out[entry.id] = [input, output];
    }
  }
  return out;
}

export interface UserDefinedProviderSummary {
  readonly id: string;
  readonly label: string;
  readonly defaultModel: string;
  readonly models: readonly string[];
  readonly baseUrl?: string;
  readonly apiKeyEnv?: string;
  readonly protocol: UserModelProtocol;
}

export function userDefinedProviders(
  builtinVendorIds: ReadonlySet<string>,
  options: UserModelsOptions = {},
): readonly UserDefinedProviderSummary[] {
  const grouped = new Map<string, LoadedUserModelEntry[]>();
  for (const entry of loadUserModels(options).entries) {
    if (entry.hidden === true) continue;
    const p = entry.provider.toLowerCase();
    if (builtinVendorIds.has(p)) continue;
    const list = grouped.get(p) ?? [];
    list.push(entry);
    grouped.set(p, list);
  }
  const out: UserDefinedProviderSummary[] = [];
  for (const [providerId, entries] of grouped) {
    const firstWithEndpoint = entries.find((e) => e.baseUrl !== undefined) ?? entries[0]!;
    out.push({
      id: providerId,
      label: providerId === "custom" ? "Custom Models" : `${providerId} (custom)`,
      defaultModel: entries[0]!.id,
      models: [...new Set(entries.map((e) => e.id))],
      ...(firstWithEndpoint.baseUrl !== undefined ? { baseUrl: firstWithEndpoint.baseUrl } : {}),
      ...(firstWithEndpoint.apiKeyEnv !== undefined
        ? { apiKeyEnv: firstWithEndpoint.apiKeyEnv }
        : {}),
      protocol: firstWithEndpoint.protocol ?? "openai-compatible",
    });
  }
  return out;
}
