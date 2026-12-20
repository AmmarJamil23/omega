import { describe, expect, it, vi } from "vitest";
import type { ModelProvider } from "@omega/core";
import type { ProviderAccount } from "./account.js";
import { decorateTurnError } from "../chat/auth-error-hint.js";
import {
  availableQuotaAccounts,
  isCredentialQuotaExhaustion,
  quotaAccountsToTry,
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

  it("does not treat a per-minute rate limit that mentions quota as an exhausted account", () => {
    expect(
      isCredentialQuotaExhaustion({
        status: 429,
        message: "Quota exceeded for metric: generate_content_requests per minute per project",
      }),
    ).toBe(false);
    expect(
      isCredentialQuotaExhaustion({
        status: 429,
        message: "Resource has been exhausted (e.g. check quota).",
      }),
    ).toBe(false);
  });

  it("leaves a single account unwrapped: no cooldown, and its own error reaches the turn", async () => {
    const markExhausted = vi.fn();
    const only = provider("model", async () => {
      throw Object.assign(new Error("402 insufficient credits on this account"), { status: 402 });
    });
    const fallback = withQuotaAccountFallback({
      candidates: [{ account: account("only"), provider: only }],
      markExhausted,
    });
    expect(fallback).toBe(only);
    const error = await fallback.generate(request).catch((caught: unknown) => caught);
    expect(markExhausted).not.toHaveBeenCalled();
    expect(decorateTurnError((error as Error).message)).toContain("out of credit");
  });

  it("reports the last account's own error when every account is out of credit", async () => {
    const fallback = withQuotaAccountFallback({
      candidates: [
        {
          account: account("a"),
          provider: provider("model", async () => {
            throw Object.assign(new Error("insufficient_quota (a)"), { status: 429 });
          }),
        },
        {
          account: account("b"),
          provider: provider("model", async () => {
            throw Object.assign(new Error("insufficient_quota (b)"), { status: 429 });
          }),
        },
      ],
      markExhausted: () => undefined,
    });
    const error = await fallback.generate(request).catch((caught: unknown) => caught);
    expect((error as Error).message).toBe("insufficient_quota (b)");
    expect(decorateTurnError((error as Error).message)).toContain("out of credit");
  });

  it("moves past an account still cooling down to the next one", async () => {
    const second = vi.fn(async () => ({ content: "ok" }));
    let firstCalls = 0;
    const fallback = withQuotaAccountFallback({
      candidates: [
        {
          account: account("first"),
          provider: provider("model", async () => {
            firstCalls += 1;
            throw Object.assign(new Error("insufficient_quota"), { status: 429 });
          }),
        },
        { account: account("second"), provider: provider("model", second) },
      ],
      markExhausted: () => undefined,
    });
    await expect(fallback.generate(request)).resolves.toEqual({ content: "ok" });
    await expect(fallback.generate(request)).resolves.toEqual({ content: "ok" });
    expect(firstCalls).toBe(1);
    expect(second).toHaveBeenCalledTimes(2);
  });

  it("tries the account whose cooldown ends first when every account is cooling down", () => {
    expect(
      quotaAccountsToTry([account("late", 9_000), account("soon", 3_000)], 1_000).map(
        (item) => item.id,
      ),
    ).toEqual(["soon"]);
    expect(
      quotaAccountsToTry([account("late", 9_000), account("ready")], 1_000).map((item) => item.id),
    ).toEqual(["ready"]);
  });

  it("uses the default cooldown when a provider gives no reset hint", () => {
    expect(quotaExhaustedUntil({ status: 429, message: "insufficient_quota" }, 10)).toBe(
      10 + 60 * 60 * 1000,
    );
  });
});
