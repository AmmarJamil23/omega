import {
  AnthropicMessagesProvider,
  ChatCompletionsCompatibleProvider,
  createOpenAIAdaptiveProvider,
  isResponsesPreferredModel,
  resolveOpenAIApiMode,
  type ModelProvider,
} from "@omega/core";
import { loadCustomProviders } from "./load.js";
import type { CustomProviderDef } from "./types.js";
import { findUserModelEntry, loadUserModels } from "../../models/user-model-catalog.js";
import { applyUserModelMetadata, buildUserModelProvider } from "../../models/custom-endpoint-provider.js";

export type CustomProviderBackendResolution =
  | {
      readonly ok: true;
      readonly provider: ModelProvider;
      readonly model: string;
      readonly definition: CustomProviderDef;
      readonly source: "env" | "user";
    }
  | {
      readonly ok: false;
      readonly reason: string;
    };

export interface ResolveCustomProviderBackendOptions {
  readonly vendor: string;
  readonly model?: string;
  readonly env?: NodeJS.ProcessEnv;
  readonly workspaceRoot?: string;
  readonly fetch?: typeof fetch;
  /** The wall-clock limit of each model call (`totalTimeoutMs`); the chat passes its client default. */
  readonly totalTimeoutMs?: number;
  readonly read?: (path: string) => string;
}

export async function resolveCustomProviderBackend(
  options: ResolveCustomProviderBackendOptions,
): Promise<CustomProviderBackendResolution> {
  const env = options.env ?? process.env;
  const userOpts = {
    env,
    ...(options.workspaceRoot !== undefined ? { workspaceRoot: options.workspaceRoot } : {}),
  };
  const definition = loadCustomProviders(env, options.read)
    .find((provider) => provider.id.toLowerCase() === options.vendor.toLowerCase());
  if (definition === undefined) {
    const userCatalog = loadUserModels(userOpts);
    const vendorLower = options.vendor.trim().toLowerCase();
    const userEntry =
      (options.model !== undefined
        ? findUserModelEntry(options.model, vendorLower, userOpts)
        : undefined) ??
      userCatalog.entries.find((entry) => !entry.hidden && entry.provider.toLowerCase() === vendorLower);
    if (userEntry !== undefined) {
      const built = await buildUserModelProvider({
        entry: userEntry,
        env,
        ...(options.fetch !== undefined ? { fetch: options.fetch } : {}),
        ...(options.totalTimeoutMs !== undefined ? { totalTimeoutMs: options.totalTimeoutMs } : {}),
      });
      if (!built.ok) {
        return { ok: false, reason: built.reason };
      }
      const syntheticDef: CustomProviderDef = {
        id: userEntry.provider,
        label: userEntry.label ?? userEntry.provider,
        kind: userEntry.protocol === "anthropic" ? "anthropic" : "openai-compatible",
        ...(userEntry.baseUrl !== undefined ? { baseUrl: userEntry.baseUrl } : {}),
        apiKeyEnv: userEntry.apiKeyEnv ?? "OMEGA_MODEL_API_KEY",
        defaultModel: userEntry.id,
        models: [userEntry.id],
      };
      return {
        ok: true,
        provider: built.provider,
        model: built.model,
        definition: syntheticDef,
        source: "user",
      };
    }
    return { ok: false, reason: `unknown custom provider: ${options.vendor}` };
  }
  const model = options.model ?? definition.defaultModel;
  const userOverride = findUserModelEntry(model, definition.id, userOpts);
  if (
    userOverride !== undefined &&
    (userOverride.baseUrl !== undefined || userOverride.apiKeyEnv !== undefined || userOverride.protocol !== undefined)
  ) {
    const effectiveBaseUrl = userOverride.baseUrl ?? definition.baseUrl;
    const effectiveKeyEnv = userOverride.apiKeyEnv ?? definition.apiKeyEnv;
    const built = await buildUserModelProvider({
      entry: {
        ...userOverride,
        ...(effectiveBaseUrl !== undefined ? { baseUrl: effectiveBaseUrl } : {}),
        ...(effectiveKeyEnv !== undefined ? { apiKeyEnv: effectiveKeyEnv } : {}),
      },
      env,
      ...(options.fetch !== undefined ? { fetch: options.fetch } : {}),
      ...(options.totalTimeoutMs !== undefined ? { totalTimeoutMs: options.totalTimeoutMs } : {}),
    });
    if (!built.ok) {
      return { ok: false, reason: built.reason };
    }
    return { ok: true, provider: built.provider, model: built.model, definition, source: "user" };
  }
  const key = env[definition.apiKeyEnv]?.trim();
  if (!key) {
    return { ok: false, reason: `${definition.label} is not configured; set ${definition.apiKeyEnv}.` };
  }
  const apiMode = resolveOpenAIApiMode(env);
  const useAdaptiveResponses =
    definition.kind !== "anthropic" &&
    (apiMode === "responses" || (apiMode === "auto" && isResponsesPreferredModel(model)));
  const rawProvider: ModelProvider = definition.kind === "anthropic"
    ? new AnthropicMessagesProvider({
        id: model,
        model,
        authMode: "apiKey",
        token: () => key,
        ...(definition.baseUrl !== undefined ? { baseUrl: definition.baseUrl } : {}),
        ...(options.totalTimeoutMs !== undefined ? { totalTimeoutMs: options.totalTimeoutMs } : {}),
        ...(options.fetch !== undefined ? { fetch: options.fetch } : {}),
      })
    : useAdaptiveResponses
      ? createOpenAIAdaptiveProvider({
          id: model,
          model,
          baseUrl: definition.baseUrl ?? "",
          apiKey: key,
          apiMode,
          env,
          ...(/gemini/iu.test(model) ? { thoughtSignatureFallback: true } : {}),
          ...(options.totalTimeoutMs !== undefined ? { totalTimeoutMs: options.totalTimeoutMs } : {}),
          ...(options.fetch !== undefined ? { fetch: options.fetch } : {}),
        })
      : new ChatCompletionsCompatibleProvider({
          id: model,
          model,
          baseUrl: definition.baseUrl ?? "",
          apiKey: key,
          ...(/gemini/iu.test(model) ? { thoughtSignatureFallback: true } : {}),
          ...(options.totalTimeoutMs !== undefined ? { totalTimeoutMs: options.totalTimeoutMs } : {}),
          ...(options.fetch !== undefined ? { fetch: options.fetch } : {}),
        });
  const provider: ModelProvider = userOverride !== undefined
    ? applyUserModelMetadata(rawProvider, userOverride)
    : rawProvider;
  return {
    ok: true,
    provider,
    model,
    definition,
    source: "env",
  };
}
