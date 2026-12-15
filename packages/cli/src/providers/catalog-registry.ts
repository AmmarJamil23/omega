/**
 * Layer the models.dev catalog into the registry.
 *
 * We already download this file and already throw away everything in it except `cost`
 * (`connect/models-dev.ts:foldModelsDevApi` reads only `cost`, and the snapshot generator keeps only
 * `cost`). The catalog declared `temperature: false` for all four Codex-allowlisted models BEFORE the
 * 2026-07-24 outage. This module is the consumer that makes the rest of the file count.
 *
 * The offline-first tiering already implemented in `connect/models-dev.ts` is reused verbatim
 * (bundled snapshot → disk cache → network → stale cache), so nothing here can block a picker or a
 * chat launch on the network.
 *
 * KNOWN SIMPLIFICATION, stated rather than hidden: catalog models are keyed by PROVIDER, not by
 * endpoint, so `google` and `google-vertex` are folded into the single `google` provider as a union.
 * Their id sets overlap almost entirely and the meet keeps the narrower claim, so a wrong-endpoint
 * claim can only ever make us MORE conservative. Per-endpoint model sets are a later refinement.
 */
import { readFile } from "node:fs/promises";
import path from "node:path";
import {
  builtinModelRegistry,
  modelDescriptorsFromCatalog,
  ModelRegistry,
  type CatalogApi,
  type EndpointDescriptor,
  type ModelCapabilityKey,
  type ModelCapability,
  type ModelDescriptor,
  type ProviderDescriptor
} from "@omega/core";
import { connectHomeDir } from "../connect/store.js";
import { loadUserModels, type LoadedUserModelEntry } from "../models/user-model-catalog.js";

const CACHE_FILE = "models-dev.json";

/** Endpoint-specific upstream catalogs folded into their Omega provider. */
const EXTRA_CATALOG_SOURCES: Readonly<Record<string, readonly string[]>> = {
  google: ["google-vertex"]
};

export interface CatalogRegistryOptions {
  readonly env?: NodeJS.ProcessEnv;
  /** Override the cache directory (defaults to the profile-scoped Connect home). */
  readonly cacheDir?: string;
  /** Pre-loaded catalog payload; skips all I/O. */
  readonly api?: CatalogApi;
  /** Date string stamped into every capability note, so a refusal can quote its source. */
  readonly dated?: string;
}

/** Read the models.dev disk cache written by `loadModelsDevCatalog`. Never throws. */
export async function readCatalogCache(
  options: CatalogRegistryOptions = {}
): Promise<{ readonly api: CatalogApi; readonly fetchedAt: number } | undefined> {
  const dir = options.cacheDir ?? connectHomeDir(options.env);
  try {
    const parsed = JSON.parse(await readFile(path.join(dir, CACHE_FILE), "utf8")) as {
      fetchedAt?: number;
      api?: CatalogApi;
    };
    if (typeof parsed.fetchedAt === "number" && parsed.api !== undefined) {
      return { api: parsed.api, fetchedAt: parsed.fetchedAt };
    }
  } catch {
    // A missing or malformed cache is not an error; the builtin registry stands alone.
  }
  return undefined;
}

/** Fold a catalog payload into `ModelDescriptor`s for every provider Omega knows. */
export function catalogModelDescriptors(api: CatalogApi, dated: string): readonly ModelDescriptor[] {
  const out: ModelDescriptor[] = [];
  for (const provider of builtinModelRegistry().listProviders()) {
    const sources = [
      ...(provider.catalogProviderId !== undefined ? [provider.catalogProviderId] : []),
      ...(EXTRA_CATALOG_SOURCES[provider.id] ?? [])
    ];
    for (const source of sources) {
      out.push(...modelDescriptorsFromCatalog(api, provider.id, source, dated));
    }
  }
  return out;
}

/**
 * The registry every CLI surface should use: builtin facts first, catalog layered under them.
 *
 * Builtin claims WIN over catalog claims when they disagree, because the meet keeps the narrower
 * value and our builtin entries exist precisely to record a route we have seen fail.
 */
function userModelDescriptor(entry: LoadedUserModelEntry): ModelDescriptor {
  const capabilities: Partial<Record<ModelCapabilityKey, ModelCapability>> = {};
  if (entry.capabilities?.tools !== undefined) {
    capabilities.toolCalling = { value: entry.capabilities.tools ? "yes" : "no", source: "user" };
  }
  if (entry.capabilities?.vision !== undefined) {
    capabilities.visionInput = { value: entry.capabilities.vision ? "yes" : "no", source: "user" };
  }
  if (entry.capabilities?.reasoning !== undefined) {
    capabilities.reasoning = { value: entry.capabilities.reasoning ? "yes" : "no", source: "user" };
  }
  if (entry.capabilities?.streaming !== undefined) {
    capabilities.streaming = { value: entry.capabilities.streaming ? "yes" : "no", source: "user" };
  }
  if (entry.capabilities?.structuredOutput !== undefined) {
    capabilities.structuredOutput = { value: entry.capabilities.structuredOutput ? "yes" : "no", source: "user" };
  }
  if (entry.capabilities?.temperature !== undefined) {
    capabilities.temperature = { value: entry.capabilities.temperature ? "yes" : "no", source: "user" };
  }
  return {
    id: entry.id,
    providerId: entry.provider,
    ...(entry.label !== undefined ? { label: entry.label } : {}),
    capabilities,
    limits: {
      ...(entry.contextWindow !== undefined ? { contextTokens: { value: entry.contextWindow, source: "user" } } : {}),
      ...(entry.maxOutputTokens !== undefined ? { outputTokens: { value: entry.maxOutputTokens, source: "user" } } : {})
    },
    ...(entry.pricing?.inputPer1MUsd !== undefined && entry.pricing?.outputPer1MUsd !== undefined
      ? {
          price: {
            inputPerMillionUsd: entry.pricing.inputPer1MUsd,
            outputPerMillionUsd: entry.pricing.outputPer1MUsd,
          }
        }
      : {}),
    status: entry.hidden === true ? "deprecated" : "stable",
    source: "user"
  };
}

function withUserCatalogEntries(base: ModelRegistry, options: CatalogRegistryOptions): ModelRegistry {
  const { entries } = loadUserModels({ ...(options.env !== undefined ? { env: options.env } : {}) });
  if (entries.length === 0) return base;

  const providers: ProviderDescriptor[] = [...base.listProviders()];
  const endpoints: EndpointDescriptor[] = providers.flatMap((p) => base.listEndpoints(p.id));
  const existingProviderIds = new Set(providers.map((p) => p.id.toLowerCase()));
  const extraProviders = new Set<string>();

  const hiddenKeys = new Set(
    entries
      .filter((e) => e.hidden === true)
      .map((e) => `${e.provider.toLowerCase()}::${e.id.toLowerCase()}`)
  );

  for (const entry of entries) {
    if (entry.hidden === true) continue;
    const pKey = entry.provider.toLowerCase();
    if (base.providerId(pKey) === undefined && !existingProviderIds.has(pKey) && !extraProviders.has(pKey)) {
      extraProviders.add(pKey);
      providers.push({
        id: pKey,
        label: entry.provider === "custom" ? "Custom Models" : `${entry.provider} (custom)`,
        aliases: [],
        authMethods: entry.apiKeyEnv !== undefined
          ? [{ id: "api-key", label: `${entry.provider} API key`, envVar: entry.apiKeyEnv }]
          : [{ id: "none", label: "Custom endpoint" }],
        defaultEndpointId: "custom",
        ...(entry.apiKeyEnv === undefined ? { keyless: true } : {})
      });
      endpoints.push({
        id: "custom",
        providerId: pKey,
        label: entry.baseUrl ?? "Custom endpoint",
        transport: entry.protocol === "anthropic"
          ? "anthropic-messages"
          : entry.protocol === "responses-compatible"
            ? "responses"
            : "chat-completions",
        baseUrl: entry.baseUrl ?? "https://api.openai.com/v1",
        authMethods: entry.apiKeyEnv !== undefined ? ["api-key"] : ["none", "api-key"]
      });
    }
  }

  const baseModels: ModelDescriptor[] = [];
  for (const p of base.listProviders()) {
    for (const id of base.listModelIds(p.id, { includeDeprecated: true })) {
      if (hiddenKeys.has(`${p.id.toLowerCase()}::${id.toLowerCase()}`)) continue;
      for (const layer of base.modelLayers(p.id, id)) {
        baseModels.push(layer);
      }
    }
  }

  const userDescriptors = entries
    .filter((entry) => entry.hidden !== true)
    .map((entry) => {
      const mappedProvider = base.providerId(entry.provider) ?? entry.provider;
      return { ...userModelDescriptor(entry), providerId: mappedProvider };
    });

  return new ModelRegistry({
    providers,
    endpoints,
    models: [...baseModels, ...userDescriptors]
  });
}

export async function catalogBackedRegistry(
  options: CatalogRegistryOptions = {}
): Promise<{ readonly registry: ModelRegistry; readonly source: "catalog" | "builtin"; readonly models: number }> {
  const cached = options.api !== undefined ? { api: options.api, fetchedAt: Date.now() } : await readCatalogCache(options);
  if (cached === undefined) {
    const registry = withUserCatalogEntries(builtinModelRegistry(), options);
    return { registry, source: "builtin", models: 0 };
  }
  const dated = options.dated ?? new Date(cached.fetchedAt).toISOString().slice(0, 10);
  const descriptors = catalogModelDescriptors(cached.api, dated);
  const registry = withUserCatalogEntries(builtinModelRegistry().withModels(descriptors), options);
  return {
    registry,
    source: "catalog",
    models: descriptors.length
  };
}
