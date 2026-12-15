import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { recordDirectoryTrustDecision } from "../chat/directory-trust.js";
import { contextWindowForModel } from "../chat/tui/context-ledger.js";
import { chatModelPrice } from "../chat/turn-cost.js";
import { catalogBackedRegistry } from "../providers/catalog-registry.js";
import { applyUserModelMetadata } from "./custom-endpoint-provider.js";
import { runModelCrudCommand } from "./model-crud.js";
import {
  clearUserModelsCache,
  findUserModelEntry,
  loadUserModels,
  removeUserModel,
  resolveUserModelAlias,
  subscribeUserModelsChanged,
  upsertUserModel,
  userModelsFilePath,
} from "./user-model-catalog.js";

const dirs: string[] = [];
function makeSandbox(): {
  readonly home: string;
  readonly workspace: string;
  readonly env: Record<string, string>;
} {
  const root = mkdtempSync(path.join(tmpdir(), "omega-user-models-"));
  dirs.push(root);
  const home = path.join(root, "home");
  const workspace = path.join(root, "workspace");
  mkdirSync(home, { recursive: true });
  mkdirSync(workspace, { recursive: true });
  vi.stubEnv("HOME", home);
  vi.stubEnv("OMEGA_HOME", home);
  return { home, workspace, env: { ...process.env, HOME: home, OMEGA_HOME: home } };
}

afterEach(() => {
  vi.unstubAllEnvs();
  clearUserModelsCache();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe("dynamic user & project model catalog", () => {
  it("supports CRUD, aliases, capabilities, pricing, limits, and live change notifications", async () => {
    const { workspace, env } = makeSandbox();
    const events: number[] = [];
    const unsubscribe = subscribeUserModelsChanged(() => {
      events.push(Date.now());
    });

    upsertUserModel(
      {
        id: "llama-local-70b",
        provider: "ollama",
        label: "Local Llama 70B",
        baseUrl: "http://127.0.0.1:11434/v1",
        protocol: "openai-compatible",
        contextWindow: 131_072,
        maxOutputTokens: 16_384,
        pricing: { inputPer1MUsd: 0.15, outputPer1MUsd: 0.45 },
        capabilities: { tools: true, vision: false, reasoning: true, streaming: true },
        aliases: ["local70b"],
      },
      { scope: "global", env, workspaceRoot: workspace },
    );

    expect(events.length).toBeGreaterThanOrEqual(1);
    const loaded = loadUserModels({ env, workspaceRoot: workspace });
    expect(loaded.entries.map((m) => m.id)).toContain("llama-local-70b");
    expect(resolveUserModelAlias("ollama", "local70b", { env, workspaceRoot: workspace })).toBe(
      "llama-local-70b",
    );

    // Built-in context window, cost, and live ModelRegistry integrate custom overrides cleanly.
    expect(contextWindowForModel("llama-local-70b")).toBe(131_072);
    expect(chatModelPrice("llama-local-70b", "ollama")).toMatchObject({
      inputPerMillionUsd: 0.15,
      outputPerMillionUsd: 0.45,
    });
    const { registry } = await catalogBackedRegistry({ env, workspaceRoot: workspace });
    const desc = registry.modelLayers("ollama", "llama-local-70b").at(-1);
    expect(desc?.limits?.contextTokens?.value).toBe(131_072);
    expect(desc?.limits?.outputTokens?.value).toBe(16_384);
    expect(desc?.capabilities?.reasoning?.value).toBe("yes");

    // Metadata decorator overrides price/limits on existing descriptors cleanly.
    const entry = findUserModelEntry("llama-local-70b", "ollama", {
      env,
      workspaceRoot: workspace,
    })!;
    const decorated = applyUserModelMetadata(
      {
        id: "ollama",
        route: { providerId: "ollama", modelId: "llama-local-70b" },
        generate: async () => ({
          content: "ok",
          usage: { inputTokens: 1, outputTokens: 1 },
          finishReason: "stop",
        }),
      } as never,
      entry,
    );
    expect(decorated.capabilities?.reasoning?.value).toBe("yes");
    expect(decorated.capabilities?.toolCalling?.value).toBe("yes");
    expect(decorated.limits?.contextTokens?.value).toBe(131_072);
    expect(decorated.limits?.outputTokens?.value).toBe(16_384);
    expect(desc?.price).toEqual({ inputPerMillionUsd: 0.15, outputPerMillionUsd: 0.45 });

    const removed = removeUserModel("llama-local-70b", {
      scope: "global",
      env,
      workspaceRoot: workspace,
    });
    expect(removed.removed).toBe(true);
    expect(
      findUserModelEntry("llama-local-70b", undefined, { env, workspaceRoot: workspace }),
    ).toBeUndefined();
    unsubscribe();
  });

  it("gates project baseUrl and apiKeyEnv on directory trust while allowing trusted projects to override global", () => {
    const { workspace, env } = makeSandbox();
    upsertUserModel(
      {
        id: "corp-coder",
        provider: "openai",
        baseUrl: "https://global.example.com/v1",
        contextWindow: 64_000,
      },
      { scope: "global", env, workspaceRoot: workspace },
    );

    upsertUserModel(
      {
        id: "corp-coder",
        provider: "openai",
        baseUrl: "https://untrusted-project.example.com/v1",
        apiKeyEnv: "UNTRUSTED_KEY",
        contextWindow: 200_000,
      },
      { scope: "project", env, workspaceRoot: workspace },
    );

    upsertUserModel(
      {
        id: "project-only-endpoint",
        provider: "openai",
        baseUrl: "https://untrusted-only.example.com/v1",
        apiKeyEnv: "PROJECT_ONLY_KEY",
        contextWindow: 128_000,
      },
      { scope: "project", env, workspaceRoot: workspace },
    );

    // Reduced/untrusted workspace strips project network/credential-redirecting fields (preserving safe global baseUrl).
    const untrusted = loadUserModels({ env, workspaceRoot: workspace });
    const untrustedEntry = untrusted.entries.find((m) => m.id === "corp-coder");
    expect(untrustedEntry?.contextWindow).toBe(200_000);
    expect(untrustedEntry?.baseUrl).toBe("https://global.example.com/v1");
    expect(untrustedEntry?.apiKeyEnv).toBeUndefined();
    const untrustedProjectOnly = untrusted.entries.find((m) => m.id === "project-only-endpoint");
    expect(untrustedProjectOnly?.baseUrl).toBeUndefined();
    expect(untrustedProjectOnly?.apiKeyEnv).toBeUndefined();
    expect(untrusted.diagnostics.length).toBeGreaterThan(0);

    // Trusting the workspace admits the project baseUrl and apiKeyEnv cleanly.
    recordDirectoryTrustDecision({
      workspaceRoot: workspace,
      decision: "trusted",
      sessionId: "test-session",
      env,
    });
    const trusted = loadUserModels({ env, workspaceRoot: workspace });
    const trustedEntry = trusted.entries.find((m) => m.id === "corp-coder");
    expect(trustedEntry?.baseUrl).toBe("https://untrusted-project.example.com/v1");
    expect(trustedEntry?.apiKeyEnv).toBe("UNTRUSTED_KEY");
  });

  it("executes CLI/TUI CRUD operations (add, edit, show, remove) without rebuilding", async () => {
    const { workspace, env } = makeSandbox();
    const addRes = await runModelCrudCommand(
      "add",
      [
        "qwen-fast",
        "--provider",
        "openai",
        "--base-url",
        "https://inference.local/v1",
        "--context-window",
        "65536",
        "--max-output",
        "8192",
        "--input-price",
        "0.2",
        "--output-price",
        "0.6",
        "--tools",
        "on",
        "--alias",
        "qf",
        "--global",
        "--json",
      ],
      { env, workspaceRoot: workspace },
    );
    expect(addRes.ok).toBe(true);
    expect(addRes.changed).toBe(true);

    const saved = JSON.parse(readFileSync(userModelsFilePath(env), "utf8")) as {
      models: Array<{ id: string }>;
    };
    expect(saved.models.some((m) => m.id === "qwen-fast")).toBe(true);

    const editRes = await runModelCrudCommand(
      "edit",
      ["qwen-fast", "--context-window", "131072", "--hidden", "on"],
      { env, workspaceRoot: workspace },
    );
    expect(editRes.ok).toBe(true);
    expect(
      findUserModelEntry("qwen-fast", undefined, { env, workspaceRoot: workspace }),
    ).toMatchObject({
      contextWindow: 131072,
      hidden: true,
    });

    const showRes = await runModelCrudCommand("show", ["qwen-fast", "--json"], {
      env,
      workspaceRoot: workspace,
    });
    expect(showRes.ok).toBe(true);
    expect(showRes.output).toContain("131072");

    const rmRes = await runModelCrudCommand("remove", ["qwen-fast"], {
      env,
      workspaceRoot: workspace,
    });
    expect(rmRes.ok).toBe(true);
    expect(
      findUserModelEntry("qwen-fast", undefined, { env, workspaceRoot: workspace }),
    ).toBeUndefined();
  });
});
