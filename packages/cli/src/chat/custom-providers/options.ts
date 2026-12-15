import { detectProviders } from "../onboarding-wizard.js";
import type { TuiModelOption } from "../tui/types.js";
import { loadCustomProviders } from "./load.js";
import { userDefinedProviders } from "../../models/user-model-catalog.js";

export function customProviderOptions(
  env: NodeJS.ProcessEnv = process.env,
  read?: (path: string) => string,
): readonly TuiModelOption[] {
  return loadCustomProviders(env, read).map((p) => {
    const configured = typeof env[p.apiKeyEnv] === "string" && env[p.apiKeyEnv]!.length > 0;
    return {
      vendor: p.id,
      label: p.label,
      defaultModel: p.defaultModel,
      configured,
      via: configured ? "env" : "none",
    } satisfies TuiModelOption;
  });
}

export function customProviderDefaultModel(
  vendor: string,
  env: NodeJS.ProcessEnv = process.env,
  read?: (path: string) => string,
): string | undefined {
  return loadCustomProviders(env, read)
    .find((provider) => provider.id.toLowerCase() === vendor.toLowerCase())
    ?.defaultModel;
}

export function detectAllProviderOptions(
  env: NodeJS.ProcessEnv = process.env,
  read?: (path: string) => string,
  workspaceRoot?: string,
): readonly TuiModelOption[] {
  const builtin: readonly TuiModelOption[] = detectProviders(env).map((p) => ({
    vendor: p.vendor,
    label: p.label,
    defaultModel: p.defaultModel,
    configured: p.configured,
    via: p.via,
    ...(p.authMode !== undefined ? { authMode: p.authMode } : {}),
    ...(p.credential !== undefined ? { credential: p.credential } : {}),
  }));
  const seenIds = new Set(builtin.map((o) => o.vendor.toLowerCase()));
  const custom = customProviderOptions(env, read).filter((o) => {
    const id = o.vendor.toLowerCase();
    if (seenIds.has(id)) return false;
    seenIds.add(id);
    return true;
  });
  const userDefined: readonly TuiModelOption[] = read !== undefined
    ? []
    : userDefinedProviders(seenIds, { env, ...(workspaceRoot !== undefined ? { workspaceRoot } : {}) })
        .map((p) => {
          const hasKey =
            p.apiKeyEnv !== undefined
              ? Boolean(env[p.apiKeyEnv]?.trim())
              : Boolean(env["OMEGA_MODEL_API_KEY"]?.trim());
          const isLocal =
            p.baseUrl !== undefined &&
            /^https?:\/\/(?:localhost|127\.0\.0\.1|\[::1\]|0\.0\.0\.0)(?:[:\/]|$)/iu.test(p.baseUrl);
          const configured = hasKey || (p.apiKeyEnv === undefined && isLocal);
          return {
            vendor: p.id,
            label: p.label,
            defaultModel: p.defaultModel,
            configured,
            via: configured ? "env" : "none",
          } satisfies TuiModelOption;
        });
  return [...builtin, ...custom, ...userDefined];
}
