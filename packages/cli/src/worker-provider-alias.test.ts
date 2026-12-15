import { describe, expect, it } from "vitest";
import type { ModelProvider } from "@omega/core";
import { formatWorkerRunError, workerProvidersForArgs } from "./worker-provider-alias.js";

function fakeProvider(id: string): ModelProvider {
  return {
    id,
    supports: { tools: false, structuredOutput: false, streaming: false },
    async generate() {
      return { outputText: "ok", finishReason: "stop" };
    },
  };
}

describe("workerProvidersForArgs", () => {
  it("registers an alias under --model when --provider-id is omitted for a non-echo provider", () => {
    const base = fakeProvider("openrouter:openai/gpt-4o-mini");
    const providers = workerProvidersForArgs(
      ["--provider", "openrouter", "--model", "openai/gpt-4o-mini", "--max-runs", "1"],
      base,
    );
    expect(providers.map((p) => p.id)).toEqual([
      "openrouter:openai/gpt-4o-mini",
      "openai/gpt-4o-mini",
    ]);
  });

  it("does not add an alias when --provider-id is explicitly provided or provider is echo", () => {
    const base = fakeProvider("custom-id");
    expect(
      workerProvidersForArgs(
        ["--provider", "openrouter", "--model", "openai/gpt-4o-mini", "--provider-id", "custom-id"],
        base,
      ).map((p) => p.id),
    ).toEqual(["custom-id"]);
    const echo = fakeProvider("echo");
    expect(
      workerProvidersForArgs(["--model", "openai/gpt-4o-mini"], echo).map((p) => p.id),
    ).toEqual(["echo"]);
  });
});

describe("formatWorkerRunError", () => {
  it("rewrites core SDK missing-provider advice into CLI --provider-id / --backend guidance", () => {
    const sdkError =
      "$.model: No provider is registered for model 'openai/gpt-4o-mini'. Register a provider matching the agent's model id: providers: [model] for createOmega/runAgent, or registry.register(model) on a ProviderRegistry for createAgentContract/OmegaRuntime.";
    const formatted = formatWorkerRunError(sdkError);
    expect(formatted).toContain("--provider-id openai/gpt-4o-mini");
    expect(formatted).toContain("--backend");
    expect(formatted).not.toContain("createOmega");
    expect(formatted).not.toContain("registry.register");
  });

  it("leaves unrelated errors unchanged", () => {
    expect(formatWorkerRunError("tool timeout")).toBe("tool timeout");
    expect(formatWorkerRunError(undefined)).toBeUndefined();
  });
});
