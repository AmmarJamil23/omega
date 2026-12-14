import { describe, expect, it } from "vitest";
import { ChatCompletionsCompatibleProvider, createProviderFromModel, modelProviderDefaults, type ModelProvider, type ModelRequest, type ModelResponse } from "@omega/core";
import { wrapCliModelRetry } from "./backend-provider.js";
import { runSocietyRunSubcommand } from "./society-run-command.js";
import { createSocietyRunBudget } from "./society/run-budget.js";

function makeIo(provider: ModelProvider, env: NodeJS.ProcessEnv = {}) {
  let out = "";
  let err = "";
  return {
    io: {
      stdout: { write: (s: string) => { out += s; return true; } },
      stderr: { write: (s: string) => { err += s; return true; } },
      env,
      resolveModel: async () => ({ ok: true as const, provider, model: "standin" })
    },
    out: () => out,
    err: () => err
  };
}

describe("At-scale CLI society hardening regressions", () => {
  it("bad OMEGA_SOCIETY_FAN_OUT_CONCURRENCY names the setting and exits 2", async () => {
    const provider: ModelProvider = {
      id: "openai:standin",
      supports: ["text"],
      async generate() { return { content: "unused" }; }
    };
    const { io, err } = makeIo(provider, { OMEGA_SOCIETY_FAN_OUT_CONCURRENCY: "64" });
    const code = await runSocietyRunSubcommand(["--route", "elastic", "--max-agents", "4", "--goal", "test"], io);
    expect(code).toBe(2);
    expect(err()).toContain("OMEGA_SOCIETY_FAN_OUT_CONCURRENCY");
    expect(err()).toContain("64");
  });

  it("elastic route exits 1 with deliverable:false, names missing unit, and includes failed member reason in --json", async () => {
    const provider: ModelProvider = {
      id: "openai:standin",
      supports: ["text"],
      async generate(req: ModelRequest): Promise<ModelResponse> {
        const prompt = req.messages.map((m) => (typeof m.content === "string" ? m.content : "")).join("\n");
        if (prompt.includes("independent sub-tasks") || prompt.includes("JSON array")) {
          return {
            content: JSON.stringify([
              { id: "u0", subtask: "TASK1:sum(1,2)" },
              { id: "u1", subtask: "TASK2:sum(2,3)" },
              { id: "u2", subtask: "TASK3:FAIL_ME" },
              { id: "u3", subtask: "TASK4:sum(4,5)" }
            ]),
            usage: { inputTokens: 10, outputTokens: 10, totalTokens: 20 }
          };
        }
        if (prompt.includes("TASK3:FAIL_ME")) {
          throw new Error("HTTP 500 upstream failure");
        }
        return { content: "SOLVED_UNIT", usage: { inputTokens: 10, outputTokens: 10, totalTokens: 20 } };
      }
    };
    const { io, out } = makeIo(provider, {});
    const code = await runSocietyRunSubcommand(
      ["--route", "elastic", "--max-agents", "4", "--goal", "solve 4 tasks", "--json"],
      io
    );
    expect(code).toBe(1);
    const report = JSON.parse(out()) as {
      deliverable: boolean;
      terminatedBy: string | null;
      members: Array<{ status: string; reason?: string }>;
    };
    expect(report.deliverable).toBe(false);
    expect(report.terminatedBy ?? "").toContain("u2");
    const failedMembers = report.members.filter((m) => m.status === "failed");
    expect(failedMembers.length).toBeGreaterThanOrEqual(1);
    expect(failedMembers[0]?.reason ?? "").toContain("HTTP 500");
  });

  it("--max-agents raises elastic in-flight concurrency above 4 when env override is unset", async () => {
    let inFlight = 0;
    let peakInFlight = 0;
    const units = Array.from({ length: 12 }, (_, i) => ({ id: `u${i}`, subtask: `unit-${i}` }));
    const provider: ModelProvider = {
      id: "openai:standin",
      supports: ["text"],
      async generate(req: ModelRequest): Promise<ModelResponse> {
        const prompt = req.messages.map((m) => (typeof m.content === "string" ? m.content : "")).join("\n");
        if (prompt.includes("independent sub-tasks") || prompt.includes("JSON array")) {
          return { content: JSON.stringify(units), usage: { inputTokens: 10, outputTokens: 10, totalTokens: 20 } };
        }
        inFlight += 1;
        peakInFlight = Math.max(peakInFlight, inFlight);
        await new Promise((r) => setTimeout(r, 40));
        inFlight -= 1;
        return { content: "DONE", usage: { inputTokens: 10, outputTokens: 10, totalTokens: 20 } };
      }
    };
    const { io } = makeIo(provider, {});
    const code = await runSocietyRunSubcommand(
      ["--route", "elastic", "--max-agents", "12", "--goal", "run 12 units", "--json"],
      io
    );
    expect(code).toBe(0);
    expect(peakInFlight).toBeGreaterThan(4);
  });


});

describe("society elastic recovery and CLI 429 retry", () => {
  it("elastic route retries only the failed unit in the next round and delivers exit 0 when it recovers", async () => {
    let failOnce = true;
    const provider: ModelProvider = {
      id: "openai:standin",
      supports: ["text"],
      async generate(req: ModelRequest): Promise<ModelResponse> {
        const prompt = req.messages.map((m) => (typeof m.content === "string" ? m.content : "")).join("\n");
        if (prompt.includes("independent sub-tasks") || prompt.includes("JSON array")) {
          return {
            content: JSON.stringify([
              { id: "u0", subtask: "TASK1" },
              { id: "u1", subtask: "TASK2_TRANSIENT" }
            ]),
            usage: { inputTokens: 10, outputTokens: 10, totalTokens: 20 }
          };
        }
        if (prompt.includes("TASK2_TRANSIENT") && failOnce) {
          failOnce = false;
          throw new Error("transient 500");
        }
        return { content: "RECOVERED_ANSWER", usage: { inputTokens: 10, outputTokens: 10, totalTokens: 20 } };
      }
    };
    const { io, out } = makeIo(provider, {});
    const code = await runSocietyRunSubcommand(
      ["--route", "elastic", "--max-agents", "2", "--goal", "solve 2 tasks", "--json"],
      io
    );
    expect(code).toBe(0);
    const report = JSON.parse(out()) as { deliverable: boolean; terminatedBy: string | null };
    expect(report.deliverable).toBe(true);
    expect(report.terminatedBy).toBeNull();
  });

  it("wrapCliModelRetry retries HTTP 429 with Retry-After, avoids double-wrapping, and preserves provider defaults", async () => {
    let attempts = 0;
    const raw = new ChatCompletionsCompatibleProvider({
      id: "openai:standin",
      model: "standin",
      baseUrl: "http://127.0.0.1:9/v1",
      apiKey: "k",
      fetch: (async () => {
        attempts += 1;
        if (attempts <= 2) {
          return new Response(JSON.stringify({ error: { message: "Rate limit" } }), {
            status: 429,
            headers: { "content-type": "application/json", "retry-after": "0" }
          });
        }
        return new Response(JSON.stringify({
          id: "cmpl-ok",
          choices: [{ index: 0, message: { role: "assistant", content: "ok after 429" }, finish_reason: "stop" }],
          usage: { prompt_tokens: 5, completion_tokens: 5, total_tokens: 10 }
        }), { status: 200, headers: { "content-type": "application/json" } });
      }) as typeof globalThis.fetch
    });
    const wrappedOnce = wrapCliModelRetry(raw, {});
    const wrappedTwice = wrapCliModelRetry(wrappedOnce, {});
    expect(wrappedTwice).toBe(wrappedOnce);
    const res = await wrappedTwice.generate({
      agent: { id: "a", name: "a", instructions: "x", model: "openai:standin" },
      messages: [{ role: "user", content: "hi" }],
      tools: []
    } as unknown as ModelRequest);
    expect(res.content).toBe("ok after 429");
    expect(attempts).toBe(3);

    // Ensure wrapped providers preserve provider defaults metadata (`omega contract --backend anthropic`).
    const anthropic = createProviderFromModel("anthropic:claude-sonnet-4-6", { env: { ANTHROPIC_API_KEY: "test-key" } });
    const wrappedAnthropic = wrapCliModelRetry(anthropic, {});
    const agent = { id: "a", name: "a", instructions: "x", model: "claude-sonnet-4-6" };
    const beforeDefaults = modelProviderDefaults(anthropic, agent);
    const afterDefaults = modelProviderDefaults(wrappedAnthropic, agent);
    expect(afterDefaults).toEqual(beforeDefaults);
    expect(afterDefaults?.defaults.length).toBeGreaterThan(0);
  });
});
