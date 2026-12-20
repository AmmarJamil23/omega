import { describe, expect, it, vi } from "vitest";
import type { ModelProvider } from "@omega/core";
import type { ProviderAccount } from "./account.js";
import {
  availableQuotaAccounts,
  isCredentialQuotaExhaustion,
  quotaExhaustedUntil,
  withQuotaAccountFallback,
} from "./quota-failover.js";

function account(id: string, quotaExhaustedUntil?: number): ProviderAccount {
  return {
    id,
    providerId: "openrouter",
    label: id,
    authMethod: "api-key",
    scope: "local",
    createdAt: "2026-01-01T00:00:00.000Z",
    status: "active",
    ...(quotaExhaustedUntil !== undefined ? { quotaExhaustedUntil } : {}),
    provenance: "providers-v2",
  };
}

function provider(id: string, generate: ModelProvider["generate"]): ModelProvider {
  return { id, supports: ["text"], generate };
}

const request = { agent: {}, messages: [], tools: [], modalities: ["text"] } as never;

describe("quota-aware provider accounts", () => {
  it("recognizes account quota exhaustion but not a plain burst rate limit", () => {
    expect(isCredentialQuotaExhaustion({ status: 429, message: "insufficient_quota" })).toBe(true);
    expect(isCredentialQuotaExhaustion({ status: 429, message: "too many requests" })).toBe(false);
    expect(isCredentialQuotaExhaustion({ status: 402, message: "payment required" })).toBe(true);
  });

  it("skips an account until its persisted cooldown expires", () => {
    expect(
      availableQuotaAccounts([account("a", 2_000), account("b")], 1_000).map((item) => item.id),
    ).toEqual(["b"]);
    expect(availableQuotaAccounts([account("a", 2_000)], 2_000).map((item) => item.id)).toEqual([
      "a",
    ]);
  });

  it("marks the failed key and switches to the next key in order", async () => {
    const error = Object.assign(new Error("insufficient_quota"), {
      status: 429,
      retryAfterMs: 5_000,
    });
    const markExhausted = vi.fn();
    const first = account("first");
    const second = account("second");
    const fallback = withQuotaAccountFallback({
      candidates: [
        {
          account: first,
          provider: provider("openrouter-model", async () => {
            throw error;
          }),
        },
        {
          account: second,
          provider: provider("openrouter-model", async () => ({ content: "ok" })),
        },
      ],
      markExhausted,
    });

    await expect(fallback.generate(request)).resolves.toEqual({ content: "ok" });
    expect(markExhausted).toHaveBeenCalledWith("first", expect.any(Number));
    expect(markExhausted.mock.calls[0]![1]).toBeGreaterThanOrEqual(Date.now() + 4_900);
    expect(fallback.id).toBe("openrouter-model");
  });

  it("does not expose the account id in the exhausted error", async () => {
    const accountId = "acct_secret-account-id";
    const fallback = withQuotaAccountFallback({
      candidates: [
        {
          account: account(accountId),
          provider: provider("model", async () => {
            throw new Error("insufficient_quota");
          }),
        },
      ],
      markExhausted: () => undefined,
    });
    const error = await fallback.generate(request).catch((caught: unknown) => caught);
    expect(String(error)).not.toContain(accountId);
  });

  it("uses the default cooldown when a provider gives no reset hint", () => {
    expect(quotaExhaustedUntil({ status: 429, message: "insufficient_quota" }, 10)).toBe(
      10 + 60 * 60 * 1000,
    );
  });
});
