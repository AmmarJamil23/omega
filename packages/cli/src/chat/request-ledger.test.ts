import { describe, expect, it } from "vitest";
import { requestLedgerFromTrace } from "./request-ledger.js";
import type { TraceEvent } from "@omega/core";

function event(
  kind: TraceEvent["kind"],
  data: Record<string, unknown>,
  runId = "run-lead",
): TraceEvent {
  return {
    id: `${kind}-${runId}-${Math.random()}`,
    traceId: "trace",
    runId,
    kind,
    timestamp: new Date().toISOString(),
    data: data as TraceEvent["data"],
  };
}

describe("per-turn request ledger", () => {
  it("keeps every physical response with served model, cache/reasoning usage, and kind", () => {
    const rows = requestLedgerFromTrace([
      event("run.started", { agentId: "chat" }),
      event("model.requested", {
        model: "configured",
        providerId: "openai",
        requestModel: "gpt-4o",
      }),
      event("model.responded", {
        providerName: "openai",
        responseModel: "gpt-4o-2024-08-06",
        usage: {
          inputTokens: 100,
          outputTokens: 20,
          reasoningTokens: 5,
          cacheReadInputTokens: 30,
          cacheWriteInputTokens: 10,
        },
      }),
      event("model.requested", {
        model: "configured",
        providerId: "anthropic",
        requestModel: "claude-sonnet",
      }),
      event("model.responded", {
        usage: { inputTokens: 50, outputTokens: 10 },
      }),
    ]);

    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({
      kind: "lead",
      model: "gpt-4o-2024-08-06",
      provider: "openai",
      inputTokens: 100,
      outputTokens: 20,
      reasoningTokens: 5,
      cacheReadInputTokens: 30,
      cacheWriteInputTokens: 10,
    });
    expect(rows[1]).toMatchObject({
      kind: "retry",
      model: "claude-sonnet",
      provider: "anthropic",
      inputTokens: 50,
      outputTokens: 10,
    });
  });

  it("classifies compaction and router failover runs", () => {
    const rows = requestLedgerFromTrace([
      event("run.started", { agentId: "chat-compaction", agentName: "Chat compaction" }, "compact"),
      event("model.requested", { model: "compact", providerId: "anthropic" }, "compact"),
      event(
        "model.responded",
        {
          providerName: "anthropic",
          responseModel: "claude-sonnet",
          usage: { inputTokens: 10, outputTokens: 5 },
        },
        "compact",
      ),
      event("run.started", { agentId: "chat" }, "failover"),
      event("model.requested", { model: "router", providerId: "router" }, "failover"),
      event(
        "model.responded",
        {
          providerName: "openai",
          responseModel: "gpt-4o",
          modelRouter: { attempt: 2 },
          usage: { inputTokens: 20, outputTokens: 5 },
        },
        "failover",
      ),
    ]);
    expect(rows.map((row) => row.kind)).toEqual(["compaction", "failover"]);
  });
});
