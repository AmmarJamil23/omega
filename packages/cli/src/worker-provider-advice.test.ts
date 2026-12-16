import { EchoModelProvider, type ModelProvider } from "@omega/core";
import { describe, expect, it } from "vitest";
import { workerProviders, workerRunErrorText } from "./worker-provider-advice.js";

const vendor = (id: string, requestModel?: string): ModelProvider =>
  ({ ...new EchoModelProvider(), id, ...(requestModel !== undefined ? { requestModel } : {}), generate: async () => { throw new Error("not called"); } }) as unknown as ModelProvider;
const ids = (providers: ModelProvider[]) => providers.map((provider) => provider.id);

describe("workerProviders", () => {
  it("adds the --model value, else OMEGA_MODEL, and the adapter's request model, without repeating the provider's own id", () => {
    expect(ids(workerProviders(["--provider", "openrouter", "--model", "openai/gpt-4o-mini"], vendor("openrouter:openai/gpt-4o-mini"), {})))
      .toEqual(["openrouter:openai/gpt-4o-mini", "openai/gpt-4o-mini"]);
    expect(ids(workerProviders(["--provider", "openrouter"], vendor("openrouter:openai/gpt-4o-mini"), { OMEGA_MODEL: "openai/gpt-4o-mini" })))
      .toEqual(["openrouter:openai/gpt-4o-mini", "openai/gpt-4o-mini"]);
    expect(ids(workerProviders(["--provider", "openai", "--model", "gpt4o"], vendor("openai:gpt-4o", "gpt-4o"), {})))
      .toEqual(["openai:gpt-4o", "gpt4o", "gpt-4o"]);
    expect(ids(workerProviders(["--provider", "chat-completions", "--model", "omega-gateway"], vendor("omega-gateway"), {}))).toEqual(["omega-gateway"]);
  });

  it("adds nothing for echo or when --provider-id names the id", () => {
    expect(ids(workerProviders(["--model", "openai/gpt-4o-mini"], new EchoModelProvider(), {}))).toEqual(["echo"]);
    expect(ids(workerProviders(["--provider", "openrouter", "--model", "a/b", "--provider-id", "mine"], vendor("mine"), {}))).toEqual(["mine"]);
  });
});

describe("workerRunErrorText", () => {
  const core = (model: string) =>
    `Agent contract blocked:\n$.model: No provider is registered for model '${model}'. Register a provider matching the agent's model id: providers: [model] for createOmega/runAgent, or registry.register(model) on a ProviderRegistry for createAgentContract/OmegaRuntime. runAgent's providerFromModel is consulted only for vendor:model ids when no providers are given.`;

  it("replaces the SDK advice with the worker and queue flags, leading with --model", () => {
    const text = workerRunErrorText(core("openai/gpt-4o"));
    expect(text).toBe(
      "Agent contract blocked:\n$.model: No provider is registered for model 'openai/gpt-4o'. Start omega worker with --provider <kind> --model openai/gpt-4o (or add --provider-id openai/gpt-4o when its --model already is that model), or queue the run with --backend <vendor> --model <a model this worker serves>."
    );
    expect(text).not.toMatch(/createOmega|registry\.register/u);
  });

  it("leaves every other error as it is", () => {
    expect(workerRunErrorText("Model request failed: 500")).toBe("Model request failed: 500");
  });
});
