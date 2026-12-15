import { describe, expect, it } from "vitest";
import {
  ChatCompletionsCompatibleProvider,
  InMemoryTraceSink,
  OmegaRuntime,
  PidBudgetController,
  ProviderRegistry,
  ToolRegistry,
  createEmbodimentProfile,
  createOpenAIAdaptiveProvider,
  defineTool,
  gatewayModel,
  type AgentSpec,
  type ModelProvider,
} from "./index.js";

function makeEmbodiment() {
  let tick = 0;
  const clock = () => 1_700_000_000_000 + (tick += 1_000);
  return createEmbodimentProfile({
    enabled: true,
    memory: { now: clock, lifecycle: { now: clock, backend: { now: clock } } },
  });
}

function makeChatToolFetch(
  bodies: Array<{ messages: Array<Record<string, unknown>> }>,
  turns = 3,
): typeof fetch {
  let call = 0;
  return async (_url, init) => {
    const body = JSON.parse(String(init?.body ?? "{}")) as {
      messages: Array<Record<string, unknown>>;
      stream?: boolean;
      model?: string;
    };
    bodies.push(body);
    call += 1;
    const model = body.model ?? "qwen4-35b";
    const toolCalls =
      call <= turns
        ? [
            {
              id: `call_${call}`,
              type: "function",
              function: { name: "read_note", arguments: JSON.stringify({ step: call }) },
            },
          ]
        : undefined;
    if (body.stream === true) {
      const base = { id: `chatcmpl_${call}`, object: "chat.completion.chunk", created: 1, model };
      const chunks = [
        JSON.stringify({
          ...base,
          choices: [
            {
              index: 0,
              delta: {
                role: "assistant",
                content: toolCalls ? "" : "All steps done.",
                ...(toolCalls
                  ? { tool_calls: toolCalls.map((tc, index) => ({ index, ...tc })) }
                  : {}),
              },
              finish_reason: null,
            },
          ],
        }),
        JSON.stringify({
          ...base,
          choices: [{ index: 0, delta: {}, finish_reason: toolCalls ? "tool_calls" : "stop" }],
          usage: {
            prompt_tokens: 100 * call,
            completion_tokens: 20,
            total_tokens: 100 * call + 20,
          },
        }),
      ];
      return new Response(`${chunks.map((c) => `data: ${c}\n\n`).join("")}data: [DONE]\n\n`, {
        status: 200,
        headers: { "content-type": "text/event-stream" },
      });
    }
    return new Response(
      JSON.stringify({
        id: `chatcmpl_${call}`,
        object: "chat.completion",
        model,
        choices: [
          {
            index: 0,
            message: {
              role: "assistant",
              content: toolCalls ? "" : "All steps done.",
              ...(toolCalls ? { tool_calls: toolCalls } : {}),
            },
            finish_reason: toolCalls ? "tool_calls" : "stop",
          },
        ],
        usage: { prompt_tokens: 100 * call, completion_tokens: 20, total_tokens: 100 * call + 20 },
      }),
      { status: 200, headers: { "content-type": "application/json" } },
    );
  };
}

async function runMultiStep(provider: ModelProvider, compactTurnHints: boolean) {
  const providers = new ProviderRegistry();
  providers.register(provider);
  const tools = new ToolRegistry();
  tools.register(
    defineTool({
      name: "read_note",
      description: "Read a note",
      inputSchema: { type: "object", properties: { step: { type: "number" } }, required: ["step"] },
      execute: async ({ step }) => ({ note: `step-${String(step)}` }),
    }),
  );
  const runtime = new OmegaRuntime({
    providers,
    tools,
    trace: new InMemoryTraceSink(),
    embodiment: makeEmbodiment(),
    compactTurnHints,
  });
  const agent: AgentSpec = {
    id: "cache-test",
    name: "CacheTest",
    instructions: "Be concise.",
    model: provider.id,
    tools: ["read_note"],
  };
  return await runtime.run(
    agent,
    { input: "Check steps 1 to 3." },
    {
      pidBudgetController: new PidBudgetController({ autonomousExecutionAdvisory: true }),
    },
  );
}

describe("ChatCompletionsCompatibleProvider turn-hint prefix immutability", () => {
  it("keeps consecutive Chat Completions requests append-only and folds inline hints into user/tool turns", async () => {
    const bodies: Array<{ messages: Array<Record<string, unknown>> }> = [];
    const provider = gatewayModel({
      env: { OMEGA_MODEL_BASE_URL: "http://127.0.0.1:9/v1", OMEGA_MODEL: "qwen4-35b" },
      fetch: makeChatToolFetch(bodies, 3),
    });
    expect(provider.keepsTurnHints).toBe(true);

    const output = await runMultiStep(provider, true);
    expect(output.content).toBe("All steps done.");
    expect(bodies).toHaveLength(4);

    // Every request N must be a byte-for-byte prefix of request N+1.
    for (let i = 0; i < bodies.length - 1; i += 1) {
      const before = bodies[i]!.messages;
      const after = bodies[i + 1]!.messages;
      expect(after.length).toBeGreaterThan(before.length);
      expect(after.slice(0, before.length), `request ${i} -> ${i + 1}`).toEqual(before);
    }

    // Inline turn hints are folded into user/tool turns rather than left as trailing system messages.
    expect(bodies[0]!.messages.map((m) => m.role)).toEqual(["system", "user"]);
    expect(String(bodies[0]!.messages[1]!.content)).toContain("[CLTH v3.4 AUTONOMOUS EXECUTION]");
    expect(String(bodies[0]!.messages[1]!.content)).toContain("<system-reminder>");
    expect(bodies.every((b) => b.messages.filter((m) => m.role === "system").length === 1)).toBe(
      true,
    );
    expect(String(bodies[1]!.messages[3]!.content)).toContain("[MEMORY CONTEXT");
  });

  it("also keeps turn hints append-only on ChatCompletionsCompatibleProvider when compactTurnHints is off", async () => {
    const bodies: Array<{ messages: Array<Record<string, unknown>> }> = [];
    const provider = new ChatCompletionsCompatibleProvider({
      id: "chat-test",
      model: "qwen4-35b",
      baseUrl: "http://127.0.0.1:9/v1",
      fetch: makeChatToolFetch(bodies, 2),
    });

    await runMultiStep(provider, false);
    expect(bodies).toHaveLength(3);
    for (let i = 0; i < bodies.length - 1; i += 1) {
      const before = bodies[i]!.messages;
      const after = bodies[i + 1]!.messages;
      expect(after.slice(0, before.length), `request ${i} -> ${i + 1}`).toEqual(before);
    }
  });

  it("supports adaptive providers in auto chat mode and respects keepsTurnHints: false opt-out", async () => {
    const chatBodies: Array<{ messages: Array<Record<string, unknown>> }> = [];
    const adaptive = createOpenAIAdaptiveProvider({
      id: "adaptive-qwen",
      model: "qwen4-35b",
      baseUrl: "http://127.0.0.1:9/v1",
      apiMode: "auto",
      fetch: makeChatToolFetch(chatBodies, 2),
    });
    expect(adaptive.activeTransport).toBe("chat");
    expect((adaptive as ModelProvider).keepsTurnHints).toBe(true);

    await runMultiStep(adaptive, true);
    expect(chatBodies).toHaveLength(3);
    for (let i = 0; i < chatBodies.length - 1; i += 1) {
      const before = chatBodies[i]!.messages;
      const after = chatBodies[i + 1]!.messages;
      expect(after.slice(0, before.length)).toEqual(before);
    }

    const optOut = new ChatCompletionsCompatibleProvider({
      id: "opt-out",
      model: "qwen4-35b",
      baseUrl: "http://127.0.0.1:9/v1",
      keepsTurnHints: false,
      fetch: makeChatToolFetch([], 1),
    });
    expect(Object.hasOwn(optOut, "keepsTurnHints")).toBe(false);
  });

  it("folds inline reminders after assistant turns into a user turn and masks held secrets", async () => {
    const bodies: Array<{ messages: Array<Record<string, unknown>> }> = [];
    const secret = "sk-test-secret-prefix-987654321";
    const prior = process.env.OMEGA_TEST_HINT_MASK_SECRET;
    process.env.OMEGA_TEST_HINT_MASK_SECRET = secret;
    try {
      const provider = new ChatCompletionsCompatibleProvider({
        id: "mask-test",
        model: "qwen4-35b",
        baseUrl: "http://127.0.0.1:9/v1",
        fetch: makeChatToolFetch(bodies, 0),
      });
      await provider.generate({
        agent: { id: "a", name: "A", instructions: "Rules", model: "mask-test" },
        messages: [
          { role: "system", content: "Rules" },
          { role: "user", content: "Hi" },
          { role: "assistant", content: "Thinking..." },
          {
            role: "system",
            content: `Do not leak ${secret}`,
            metadata: { omegaTurnHint: true, omegaTurnHintInline: true },
          },
        ],
        tools: [],
        modalities: ["text"],
      });
      expect(bodies).toHaveLength(1);
      expect(bodies[0]!.messages.map((m) => m.role)).toEqual([
        "system",
        "user",
        "assistant",
        "user",
      ]);
      const reminder = String(bodies[0]!.messages[3]!.content);
      expect(reminder).toContain("<system-reminder>");
      expect(reminder).not.toContain(secret);
    } finally {
      if (prior === undefined) delete process.env.OMEGA_TEST_HINT_MASK_SECRET;
      else process.env.OMEGA_TEST_HINT_MASK_SECRET = prior;
    }
  });
});
