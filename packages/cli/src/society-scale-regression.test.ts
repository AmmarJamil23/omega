import { describe, expect, it } from "vitest";
import { ChatCompletionsCompatibleProvider, type ModelProvider, type ModelRequest, type ModelResponse } from "@omega/core";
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

  it("wrapCliModelRetry retries HTTP 429 with Retry-After and succeeds without double-wrapping", async () => {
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
  });

  it("society spend budget reserves capacity across 20 parallel members so provider serves bounded tokens", async () => {
    let providerServedCalls = 0;
    let providerServedTokens = 0;
    const inner: ModelProvider = {
      id: "openai:standin",
      supports: ["text"],
      async generate(): Promise<ModelResponse> {
        providerServedCalls += 1;
        await new Promise((r) => setTimeout(r, 25));
        providerServedTokens += 750;
        return { content: "ok", usage: { inputTokens: 250, outputTokens: 500, totalTokens: 750 } };
      }
    };
    const budget = createSocietyRunBudget({ tokens: 5000 }, "standin");
    const wrapped = budget.wrap(inner);
    const prompt = "x".repeat(1000); // ~250 tokens
    const results = await Promise.allSettled(
      Array.from({ length: 20 }, () =>
        wrapped.generate({
          agent: { id: "a", name: "a", instructions: "x", model: "openai:standin" },
          messages: [{ role: "user", content: prompt }],
          tools: []
        } as unknown as ModelRequest)
      )
    );
    expect(budget.stopped()?.flag).toBe("--token-budget");
    // Must NOT have dispatched all 20 calls (20 * 750 = 15,000 tokens); bounded near 5,000 + ~1-2 calls!
    expect(providerServedCalls).toBeLessThanOrEqual(8);
    expect(providerServedTokens).toBeLessThanOrEqual(6000);
    expect(results.some((r) => r.status === "rejected")).toBe(true);
  });
});
