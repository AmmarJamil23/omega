import { describe, expect, it } from "vitest";
import type { ModelProvider, ModelRequest } from "@omega/core";
import {
  DEFAULT_MODEL_MAX_CONCURRENCY,
  DEFAULT_MODEL_REQUESTS_PER_MINUTE,
  OMEGA_MODEL_MAX_CONCURRENCY_ENV,
  OMEGA_MODEL_REQUESTS_PER_MINUTE_ENV,
  createSessionModelRateLimitPool,
  modelRateLimitKey,
  resolveModelRateLimitConfig,
} from "./model-rate-limit.js";

function provider(
  modelId: string,
  accountId = "acct-1",
  generate: ModelProvider["generate"] = async () => ({ content: "ok" }),
): ModelProvider {
  return {
    id: `openai:${modelId}`,
    supports: ["text"],
    route: { providerId: "openai", endpointId: "api", modelId, accountId },
    generate,
  };
}

describe("session model rate-limit pool", () => {
  it("uses protective defaults and accepts explicit RPM and concurrency settings", () => {
    expect(resolveModelRateLimitConfig({})).toEqual({
      requestsPerMinute: DEFAULT_MODEL_REQUESTS_PER_MINUTE,
      maxConcurrentRequests: DEFAULT_MODEL_MAX_CONCURRENCY,
    });
    expect(
      resolveModelRateLimitConfig({
        [OMEGA_MODEL_REQUESTS_PER_MINUTE_ENV]: "120",
        [OMEGA_MODEL_MAX_CONCURRENCY_ENV]: "8",
      }),
    ).toEqual({ requestsPerMinute: 120, maxConcurrentRequests: 8 });
  });

  it.each([
    [OMEGA_MODEL_REQUESTS_PER_MINUTE_ENV, "0"],
    [OMEGA_MODEL_REQUESTS_PER_MINUTE_ENV, "nope"],
    [OMEGA_MODEL_MAX_CONCURRENCY_ENV, "0"],
    [OMEGA_MODEL_MAX_CONCURRENCY_ENV, "1.5"],
  ])("rejects invalid %s=%s", (name, value) => {
    expect(() => resolveModelRateLimitConfig({ [name]: value })).toThrow(name);
  });

  it("keys all models on one provider account together, but keeps accounts separate", () => {
    const first = provider("gpt-5");
    const second = provider("gpt-5-mini");
    const otherAccount = provider("gpt-5", "acct-2");
    expect(modelRateLimitKey(first)).toBe(modelRateLimitKey(second));
    expect(modelRateLimitKey(first)).not.toBe(modelRateLimitKey(otherAccount));
  });

  it("shares one concurrency slot across model calls for the same account", async () => {
    let releaseFirst!: () => void;
    const firstStarted = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    let calls = 0;
    const make = (model: string) =>
      provider(model, "acct-shared", async () => {
        calls += 1;
        if (calls === 1) await firstStarted;
        return { content: "ok" };
      });
    const pool = createSessionModelRateLimitPool({
      [OMEGA_MODEL_REQUESTS_PER_MINUTE_ENV]: "6000",
      [OMEGA_MODEL_MAX_CONCURRENCY_ENV]: "1",
    });
    const request: ModelRequest = {
      agent: { id: "test", name: "test", model: "openai", instructions: "Answer." },
      messages: [],
      tools: [],
      modalities: ["text"],
    };
    const flush = async (): Promise<void> => {
      for (let i = 0; i < 32; i += 1) await Promise.resolve();
    };
    const first = pool.wrap(make("gpt-5")).generate(request);
    await flush();
    const second = pool.wrap(make("gpt-5-mini")).generate(request);
    await flush();
    expect(calls).toBe(1);
    releaseFirst();
    await Promise.all([first, second]);
    expect(calls).toBe(2);
  });
});
