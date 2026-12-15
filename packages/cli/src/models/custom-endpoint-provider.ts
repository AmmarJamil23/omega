import {
  AnthropicMessagesProvider,
  ChatCompletionsCompatibleProvider,
  createOpenAIAdaptiveProvider,
  isResponsesPreferredModel,
  modelProviderDeclaration,
  resolveOpenAIApiMode,
  unknownModelCapabilitySet,
  type Modality,
  type ModelCapabilitySet,
  type ModelProvider,
  type ModelRequest,
} from "@omega/core";
import { vendorEnvApiKey } from "../connect/backend.js";
import { isConnectVendor } from "../connect/store.js";
import { profileConnectStore } from "../chat/profiles.js";
import {
  normalizeUserModelProtocol,
  type LoadedUserModelEntry,
  type UserModelCapabilities,
} from "./user-model-catalog.js";

export interface BuildUserModelProviderOptions {
  readonly entry: LoadedUserModelEntry;
  readonly env?: NodeJS.ProcessEnv;
  readonly fetch?: typeof fetch;
  readonly totalTimeoutMs?: number;
  readonly fallbackApiKey?: string;
}

export type BuildUserModelProviderResult =
  | { readonly ok: true; readonly provider: ModelProvider; readonly model: string }
  | { readonly ok: false; readonly reason: string };

function mapCapabilities(
  caps: UserModelCapabilities | undefined,
  base?: ModelCapabilitySet,
): ModelCapabilitySet {
  const seed = base ?? unknownModelCapabilitySet("user");
  const next: Record<
    string,
    {
      readonly value: "yes" | "no" | "unknown";
      readonly source: "user" | (typeof seed)[keyof ModelCapabilitySet]["source"];
    }
  > = {
    ...seed,
  };
  if (caps?.tools !== undefined)
    next.toolCalling = { value: caps.tools ? "yes" : "no", source: "user" };
  if (caps?.vision !== undefined)
    next.visionInput = { value: caps.vision ? "yes" : "no", source: "user" };
  if (caps?.reasoning !== undefined)
    next.reasoning = { value: caps.reasoning ? "yes" : "no", source: "user" };
  if (caps?.streaming !== undefined)
    next.streaming = { value: caps.streaming ? "yes" : "no", source: "user" };
  if (caps?.structuredOutput !== undefined) {
    next.structuredOutput = { value: caps.structuredOutput ? "yes" : "no", source: "user" };
  }
  if (caps?.temperature !== undefined) {
    next.temperature = { value: caps.temperature ? "yes" : "no", source: "user" };
  }
  return Object.freeze(next) as ModelCapabilitySet;
}

/**
 * Decorate a ModelProvider with user-specified limits, modalities, capabilities, and route identity.
 * Ensures contextWindow, maxOutputTokens, vision/tools flags, and cost/context lookups align.
 */
export function applyUserModelMetadata(
  provider: ModelProvider,
  entry: LoadedUserModelEntry,
): ModelProvider {
  const supports = new Set<Modality>(provider.supports);
  if (entry.capabilities?.vision === true) supports.add("image");
  if (entry.capabilities?.vision === false) supports.delete("image");

  const capabilities = mapCapabilities(entry.capabilities, provider.capabilities);
  const existingLimits = provider.limits ?? {};
  const limits = {
    ...existingLimits,
    ...(entry.contextWindow !== undefined
      ? { contextTokens: { value: entry.contextWindow, source: "user" as const } }
      : {}),
    ...(entry.maxOutputTokens !== undefined
      ? { outputTokens: { value: entry.maxOutputTokens, source: "user" as const } }
      : {}),
  };

  const generate = provider.generate.bind(provider);
  const stream = provider.stream?.bind(provider);
  const capOutput = (request: ModelRequest): ModelRequest => {
    if (entry.maxOutputTokens === undefined) return request;
    if (request.maxOutputTokens !== undefined) return request;
    return { ...request, maxOutputTokens: entry.maxOutputTokens };
  };

  const route = provider.route ?? {
    providerId: entry.provider,
    endpointId: entry.baseUrl !== undefined ? "custom-url" : "custom",
    modelId: entry.id,
  };

  return {
    id: provider.id,
    supports: Object.freeze([...supports]),
    ...(provider.toolResultMedia !== undefined
      ? { toolResultMedia: provider.toolResultMedia }
      : {}),
    ...(provider.honorsMaxOutputTokens !== undefined
      ? { honorsMaxOutputTokens: provider.honorsMaxOutputTokens }
      : {}),
    ...(provider.hardBudget !== undefined ? { hardBudget: provider.hardBudget } : {}),
    ...modelProviderDeclaration(provider),
    ...(provider.billing !== undefined ? { billing: provider.billing } : {}),
    capabilities,
    limits,
    route,
    generate: async (request) => await generate(capOutput(request)),
    ...(stream !== undefined && entry.capabilities?.streaming !== false
      ? {
          async *stream(request) {
            yield* stream(capOutput(request));
          },
        }
      : {}),
  };
}

/** Build a live ModelProvider from a custom `models.json` entry that specifies a `baseUrl` or custom provider. */
export async function buildUserModelProvider(
  options: BuildUserModelProviderOptions,
): Promise<BuildUserModelProviderResult> {
  const { entry } = options;
  const env = options.env ?? process.env;
  const vendor = entry.provider.trim().toLowerCase();
  const baseUrl = entry.baseUrl;

  if (baseUrl === undefined && !isConnectVendor(vendor)) {
    return {
      ok: false,
      reason: `Custom model "${entry.id}" on provider "${entry.provider}" needs a baseUrl (--base-url <url>).`,
    };
  }

  let apiKey = options.fallbackApiKey?.trim();
  if (!apiKey && entry.apiKeyEnv !== undefined) {
    apiKey = env[entry.apiKeyEnv]?.trim();
    if (!apiKey) {
      return {
        ok: false,
        reason: `Model "${entry.id}" (${entry.provider}) needs ${entry.apiKeyEnv} set in the environment.`,
      };
    }
  }
  if (!apiKey && isConnectVendor(vendor)) {
    const envHit = vendorEnvApiKey(vendor, env);
    if (envHit !== undefined) {
      apiKey = envHit.value;
    } else {
      try {
        const stored = (await profileConnectStore(env).load()).credentials[vendor];
        if (stored?.secret !== undefined && stored.secret.reveal().length > 0) {
          apiKey = stored.secret.reveal();
        }
      } catch {
        // Fall through to local/gateway key fallback below.
      }
    }
  }
  if (!apiKey) {
    apiKey = env["OMEGA_MODEL_API_KEY"]?.trim();
  }
  if (!apiKey) {
    // Allow keyless local endpoints (localhost/127.0.0.1/ollama/lmstudio) when no apiKeyEnv was demanded.
    const isLocalUrl =
      baseUrl !== undefined &&
      /^https?:\/\/(?:localhost|127\.0\.0\.1|\[::1\]|0\.0\.0\.0)(?:[:/]|$)/iu.test(baseUrl);
    if (
      entry.apiKeyEnv === undefined &&
      (isLocalUrl || vendor === "ollama" || vendor === "lmstudio")
    ) {
      apiKey = "ollama";
    } else {
      const hintEnv = entry.apiKeyEnv ?? "OMEGA_MODEL_API_KEY";
      return {
        ok: false,
        reason: `Model "${entry.id}" (${entry.provider}) is not configured; set ${hintEnv} or run \`omega login ${entry.provider}\`.`,
      };
    }
  }

  const protocol =
    normalizeUserModelProtocol(entry.protocol) ??
    (vendor === "anthropic" ? "anthropic" : "openai-compatible");
  const model = entry.id;
  const apiMode = resolveOpenAIApiMode(env);

  let rawProvider: ModelProvider;
  if (protocol === "anthropic") {
    rawProvider = new AnthropicMessagesProvider({
      id: model,
      model,
      authMode: "apiKey",
      token: () => apiKey!,
      ...(baseUrl !== undefined ? { baseUrl } : {}),
      ...(options.totalTimeoutMs !== undefined ? { totalTimeoutMs: options.totalTimeoutMs } : {}),
      ...(options.fetch !== undefined ? { fetch: options.fetch } : {}),
    });
  } else if (
    protocol === "responses-compatible" ||
    (protocol === "openai-compatible" &&
      apiMode === "responses" &&
      isResponsesPreferredModel(model))
  ) {
    rawProvider = createOpenAIAdaptiveProvider({
      id: model,
      model,
      baseUrl: baseUrl ?? "",
      apiKey,
      apiMode: protocol === "responses-compatible" ? "responses" : apiMode,
      env,
      ...(/gemini/iu.test(model) ? { thoughtSignatureFallback: true } : {}),
      ...(options.totalTimeoutMs !== undefined ? { totalTimeoutMs: options.totalTimeoutMs } : {}),
      ...(options.fetch !== undefined ? { fetch: options.fetch } : {}),
    });
  } else {
    rawProvider = new ChatCompletionsCompatibleProvider({
      id: model,
      model,
      baseUrl: baseUrl ?? "",
      apiKey,
      ...(/gemini/iu.test(model) ? { thoughtSignatureFallback: true } : {}),
      ...(options.totalTimeoutMs !== undefined ? { totalTimeoutMs: options.totalTimeoutMs } : {}),
      ...(options.fetch !== undefined ? { fetch: options.fetch } : {}),
    });
  }

  return {
    ok: true,
    provider: applyUserModelMetadata(rawProvider, entry),
    model,
  };
}
