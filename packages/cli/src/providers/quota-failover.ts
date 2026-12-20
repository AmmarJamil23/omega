/**
 * Same-provider credential failover for quota exhaustion.
 *
 * A provider account is deliberately gated in memory as soon as it returns a quota error. The
 * persistent callback records the same reset deadline in providers.json, so a new Omega process
 * starts with the exhausted account skipped until its reset instead of rediscovering the outage.
 */
import { withModelFallbacks, type ModelProvider } from "@omega/core";
import type { ProviderAccount } from "./account.js";

/** A missing provider reset hint gets a bounded cooldown rather than a permanent lockout. */
export const DEFAULT_QUOTA_COOLDOWN_MS = 60 * 60 * 1000;

const QUOTA_TEXT =
  /insufficient[_ ]quota|exceeded your current quota|out of credits?|insufficient (?:credits?|balance|funds)|usage[_ -]?limit|plan[_ -]?limit|quota(?:\b|_)/iu;

export interface QuotaAccountProvider {
  readonly account: ProviderAccount;
  readonly provider: ModelProvider;
}

/** True for an account-level quota/credit exhaustion, not a temporary burst rate limit. */
export function isCredentialQuotaExhaustion(error: unknown): boolean {
  const entries: unknown[] = [error];
  const seen = new Set<object>();
  for (let index = 0; index < entries.length && index < 8; index += 1) {
    const entry = entries[index];
    if (entry === null || (typeof entry !== "object" && typeof entry !== "function")) continue;
    if (seen.has(entry)) continue;
    seen.add(entry);
    const record = entry as {
      message?: unknown;
      status?: unknown;
      cause?: unknown;
      errors?: unknown;
    };
    const message = typeof record.message === "string" ? record.message : "";
    const status = typeof record.status === "number" ? record.status : undefined;
    if (QUOTA_TEXT.test(message) || status === 402) return true;
    if (record.cause !== undefined) entries.push(record.cause);
    if (Array.isArray(record.errors)) entries.push(...record.errors.slice(0, 8));
  }
  return false;
}

/** Compute the persisted cooldown from provider retry metadata, falling back to one hour. */
export function quotaExhaustedUntil(error: unknown, now = Date.now()): number {
  const retryAfterMs = findRetryAfterMs(error);
  const delay = retryAfterMs === undefined ? DEFAULT_QUOTA_COOLDOWN_MS : retryAfterMs;
  return now + Math.max(0, delay);
}

function findRetryAfterMs(error: unknown): number | undefined {
  const pending: unknown[] = [error];
  const seen = new Set<object>();
  for (let index = 0; index < pending.length && index < 8; index += 1) {
    const entry = pending[index];
    if (entry === null || (typeof entry !== "object" && typeof entry !== "function")) continue;
    if (seen.has(entry)) continue;
    seen.add(entry);
    const retryAfterMs = (entry as { retryAfterMs?: unknown }).retryAfterMs;
    if (typeof retryAfterMs === "number" && Number.isFinite(retryAfterMs) && retryAfterMs >= 0)
      return retryAfterMs;
    const cause = (entry as { cause?: unknown }).cause;
    if (cause !== undefined) pending.push(cause);
  }
  return undefined;
}

/** Accounts that can be tried now, preserving the provider store's default-first order. */
export function availableQuotaAccounts(
  accounts: readonly ProviderAccount[],
  now = Date.now(),
): readonly ProviderAccount[] {
  return accounts.filter(
    (account) =>
      (account.status === "active" || account.status === "unverified") &&
      (account.quotaExhaustedUntil === undefined || account.quotaExhaustedUntil <= now),
  );
}

export interface QuotaAccountFallbackOptions {
  readonly candidates: readonly QuotaAccountProvider[];
  readonly markExhausted: (accountId: string, until: number) => void | Promise<void>;
}

/**
 * Build one provider that tries each eligible account in order. The external id remains the primary
 * model id; account ids are internal to the fallback chain and never reach provider error text.
 */
export function withQuotaAccountFallback(options: QuotaAccountFallbackOptions): ModelProvider {
  if (options.candidates.length === 0)
    throw new Error("Cannot build a quota fallback with no accounts.");
  const states = options.candidates.map((candidate) => ({
    accountId: candidate.account.id,
    until: 0,
    providerId: `${candidate.provider.id}\u001f${candidate.account.id}`,
    provider: candidate.provider,
  }));
  const byProviderId = new Map(states.map((state) => [state.providerId, state]));
  const gated = states.map((state) => {
    const provider = state.provider;
    const gate = (): void => {
      if (state.until > Date.now()) {
        const error = new Error("Provider account quota is exhausted until its reset.");
        Object.assign(error, { status: 429, retryAfterMs: state.until - Date.now() });
        throw error;
      }
    };
    return {
      ...provider,
      id: state.providerId,
      generate: async (request: Parameters<ModelProvider["generate"]>[0]) => {
        gate();
        return await provider.generate(request);
      },
      ...(provider.stream !== undefined
        ? {
            async *stream(request: Parameters<NonNullable<ModelProvider["stream"]>>[0]) {
              gate();
              yield* provider.stream!(request);
            },
          }
        : {}),
    } as ModelProvider;
  });
  const composite = withModelFallbacks(gated[0]!, gated.slice(1), {
    shouldFallback: isCredentialQuotaExhaustion,
    onFailure: ({ providerId, error }) => {
      const state = byProviderId.get(providerId);
      if (state === undefined || !isCredentialQuotaExhaustion(error)) return;
      state.until = Math.max(state.until, quotaExhaustedUntil(error));
      void Promise.resolve(options.markExhausted(state.accountId, state.until)).catch(
        () => undefined,
      );
    },
  });
  // withModelFallbacks takes its public id from the primary. Restore the route's original model id
  // after using internal ids to identify each account in the failure callback.
  Object.defineProperty(composite, "id", {
    value: options.candidates[0]!.provider.id,
    writable: true,
    configurable: true,
    enumerable: true,
  });
  return composite;
}
