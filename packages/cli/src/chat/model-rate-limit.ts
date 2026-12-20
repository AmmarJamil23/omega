import {
  createModelRateLimiter,
  withModelRateLimit,
  type ModelProvider,
  type ModelRateLimiter,
} from "@omega/core";

export const OMEGA_MODEL_REQUESTS_PER_MINUTE_ENV = "OMEGA_MODEL_REQUESTS_PER_MINUTE" as const;
export const OMEGA_MODEL_MAX_CONCURRENCY_ENV = "OMEGA_MODEL_MAX_CONCURRENCY" as const;

/** Conservative defaults that protect a shared provider key without serializing a session forever. */
export const DEFAULT_MODEL_REQUESTS_PER_MINUTE = 60;
export const DEFAULT_MODEL_MAX_CONCURRENCY = 4;

export interface ModelRateLimitConfig {
  readonly requestsPerMinute: number;
  readonly maxConcurrentRequests: number;
}

export interface SessionModelRateLimitPool {
  wrap(provider: ModelProvider): ModelProvider;
}

function positiveNumber(
  value: string | undefined,
  name: string,
  integer: boolean,
): number | undefined {
  if (value === undefined || value.trim() === "") return undefined;
  const parsed = Number(value.trim());
  if (!Number.isFinite(parsed) || parsed <= 0 || (integer && !Number.isSafeInteger(parsed))) {
    throw new RangeError(
      `${name} must be ${integer ? "a positive integer" : "a positive number"}, got ${value}.`,
    );
  }
  return parsed;
}

export function resolveModelRateLimitConfig(
  env: Readonly<Record<string, string | undefined>> = process.env,
): ModelRateLimitConfig {
  return {
    requestsPerMinute:
      positiveNumber(
        env[OMEGA_MODEL_REQUESTS_PER_MINUTE_ENV],
        OMEGA_MODEL_REQUESTS_PER_MINUTE_ENV,
        false,
      ) ?? DEFAULT_MODEL_REQUESTS_PER_MINUTE,
    maxConcurrentRequests:
      positiveNumber(env[OMEGA_MODEL_MAX_CONCURRENCY_ENV], OMEGA_MODEL_MAX_CONCURRENCY_ENV, true) ??
      DEFAULT_MODEL_MAX_CONCURRENCY,
  };
}

/**
 * Provider identity deliberately excludes the model id: one API key's quota is shared by all models.
 * Stored provider accounts contribute their non-secret account id; env-backed routes fall back to the
 * provider id, which is the only safe identity available to the CLI without exposing a key.
 */
export function modelRateLimitKey(provider: ModelProvider): string {
  const route = provider.route;
  if (route !== undefined) {
    return [route.providerId, route.accountId ?? "env"].join("\u001f");
  }
  const providerId = provider.id.trim().toLowerCase();
  return providerId.includes(":") ? providerId.slice(0, providerId.indexOf(":")) : providerId;
}

export function createSessionModelRateLimitPool(
  env: Readonly<Record<string, string | undefined>> = process.env,
): SessionModelRateLimitPool {
  const config = resolveModelRateLimitConfig(env);
  const limiters = new Map<string, ModelRateLimiter>();
  const wrappedProviders = new WeakMap<ModelProvider, ModelProvider>();
  const alreadyWrapped = new WeakSet<ModelProvider>();
  return {
    wrap(provider) {
      if (provider.id === "echo" || alreadyWrapped.has(provider)) return provider;
      const existing = wrappedProviders.get(provider);
      if (existing !== undefined) return existing;
      const key = modelRateLimitKey(provider);
      let limiter = limiters.get(key);
      if (limiter === undefined) {
        limiter = createModelRateLimiter({
          requestsPerSecond: config.requestsPerMinute / 60,
          burst: config.maxConcurrentRequests,
          maxConcurrentRequests: config.maxConcurrentRequests,
        });
        limiters.set(key, limiter);
      }
      const wrapped = withModelRateLimit(provider, limiter);
      wrappedProviders.set(provider, wrapped);
      alreadyWrapped.add(wrapped);
      return wrapped;
    },
  };
}
