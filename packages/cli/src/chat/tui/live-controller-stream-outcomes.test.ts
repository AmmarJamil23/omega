// How the live chat shows a stream's end state: a factory's own retry wrapper no longer retries
// silently under the HUD-wired one, and a provider decline (content_filter) gets a notice.
import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  createRetryingModelProvider,
  InMemoryMemoryStore,
  withRefusedRetry,
  type ModelProvider,
  type ModelRequest,
  type ModelResponse,
  type ModelStreamEvent,
} from "@omega/core";
import { createLiveTuiController } from "./live-controller.js";
import type { ChatTuiController, TuiEventHandlers, TuiMessage, TuiStatus } from "./types.js";

const SKEPTIC_AGENT_IDS = new Set([
  "harness-skeptic",
  "omega-executed-spec-verifier",
  "chat-model-skeptic-verifier",
]);
const SKEPTIC_RESPONSE: ModelResponse = {
  content:
    'VERDICT: CORRECT\n{"deliverables":[],"statedCheck":null,"properties":[],"examples":[],"requiredMechanisms":[],"mechanismGroundings":[],"sizeLimits":[]}',
};

/** Fails the main turn's first `failures` sends with a replay-safe refused connection, then streams `reply`. */
class ScriptedProvider implements ModelProvider {
  readonly id = "fixture";
  readonly supports = ["text"] as const;
  mainAttempts = 0;
  constructor(
    private readonly reply: ModelResponse,
    private readonly failures = 0,
  ) {}

  async generate(request: ModelRequest): Promise<ModelResponse> {
    return SKEPTIC_AGENT_IDS.has(request.agent.id) ? SKEPTIC_RESPONSE : this.reply;
  }

  async *stream(request: ModelRequest): AsyncIterable<ModelStreamEvent> {
    if (SKEPTIC_AGENT_IDS.has(request.agent.id)) {
      yield { kind: "model.stream.completed", response: SKEPTIC_RESPONSE };
      return;
    }
    this.mainAttempts += 1;
    if (this.mainAttempts <= this.failures) {
      throw Object.assign(new Error("connection refused"), {
        code: "ECONNREFUSED",
        replaySafe: true,
      });
    }
    if (this.reply.content.length > 0)
      yield { kind: "model.stream.delta", content: this.reply.content };
    yield { kind: "model.stream.completed", response: this.reply };
  }
}

function collector(): {
  handlers: TuiEventHandlers;
  messages: TuiMessage[];
  status: Partial<TuiStatus>[];
} {
  const messages: TuiMessage[] = [];
  const status: Partial<TuiStatus>[] = [];
  const handlers: TuiEventHandlers = {
    onMessage: (message) => messages.push(message),
    onStreamDelta: () => {},
    onStreamEnd: () => {},
    onTool: () => {},
    onThinking: () => {},
    onStatus: (next) => status.push(next),
    onApproval: () => {},
    onModelOptions: () => {},
    onSocietyTree: () => {},
    onExit: () => {},
  };
  return { handlers, messages, status };
}

const settledTurn = (status: readonly Partial<TuiStatus>[]): boolean =>
  status.some((next) => next.busy === false && next.settledTurn === true);

describe("live chat stream outcomes", () => {
  let ws: string | undefined;
  let controller: ChatTuiController | undefined;
  afterEach(async () => {
    if (controller !== undefined) {
      await (controller.shutdown?.() ?? Promise.resolve(controller.stop()));
      controller = undefined;
    }
    if (ws !== undefined) {
      await rm(ws, { recursive: true, force: true, maxRetries: 3, retryDelay: 25 });
      ws = undefined;
    }
  });

  const start = async (provider: ModelProvider): Promise<ReturnType<typeof collector>> => {
    ws = await mkdtemp(path.join(tmpdir(), "omega-stream-outcomes-"));
    const c = collector();
    controller = createLiveTuiController({
      io: { provider, memory: new InMemoryMemoryStore(), workspace: ws },
      args: ["--model", "fixture", "--no-society-auto"],
      workspaceRoot: ws,
    });
    await controller.start(c.handlers);
    return c;
  };

  it("a provider that its factory already wrapped in a retry is retried once, and the HUD names each retry", async () => {
    const physical = new ScriptedProvider({ content: "recovered after retries" }, 2);
    // As the gateway factory and createProviderFromModel build it: a budget of 6 with no onRetry.
    const c = await start(
      createRetryingModelProvider(
        physical,
        withRefusedRetry({ maxRetries: 6, baseDelayMs: 1, maxDelayMs: 1 }),
      ),
    );
    controller!.submit("retry me");
    await vi.waitFor(() => expect(settledTurn(c.status)).toBe(true), { timeout: 20_000 });
    expect(physical.mainAttempts).toBe(3);
    const labels = c.status
      .map((next) => next.statusLabel)
      .filter((label): label is string => typeof label === "string");
    expect(labels.filter((label) => label.startsWith("↻ reconnecting")).length).toBe(2);
    expect(labels.some((label) => label.startsWith("↻ reconnecting 1/3"))).toBe(true);
  }, 45_000);

  it("a reply the content filter cut short is shown with a notice", async () => {
    const c = await start(
      new ScriptedProvider({
        content: "Stub: partial poem",
        decline: { kind: "content_blocked", providerReason: "content_filter" },
      }),
    );
    controller!.submit("write a long poem");
    await vi.waitFor(() => expect(settledTurn(c.status)).toBe(true), { timeout: 20_000 });
    expect(
      c.messages.some((m) => m.role === "assistant" && m.text.includes("Stub: partial poem")),
    ).toBe(true);
    expect(c.messages.filter((m) => m.role === "system").map((m) => m.text)).toContain(
      "The provider's content filter cut this reply short. It may be incomplete.",
    );
  }, 45_000);

  it("a reply the content filter blocked outright says so", async () => {
    const c = await start(
      new ScriptedProvider({
        content: "",
        decline: { kind: "content_blocked", providerReason: "content_filter" },
      }),
    );
    controller!.submit("write a long poem");
    await vi.waitFor(() => expect(settledTurn(c.status)).toBe(true), { timeout: 20_000 });
    const systemTexts = c.messages.filter((m) => m.role === "system").map((m) => m.text);
    expect(systemTexts, JSON.stringify(c.messages)).toContain(
      "The provider's content filter blocked this reply.",
    );
  }, 45_000);
});
