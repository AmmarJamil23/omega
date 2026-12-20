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
      kind: "lead",
      model: "claude-sonnet",
      provider: "anthropic",
      inputTokens: 50,
      outputTokens: 10,
    });
  });

  it("counts a tool loop's responses as lead requests and keeps retry for an explicit marker", () => {
    const rows = requestLedgerFromTrace([
      event("run.started", { agentId: "chat" }),
      event("model.responded", {
        providerName: "openai",
        responseModel: "gpt-4o",
        usage: { inputTokens: 10, outputTokens: 1 },
      }),
      event("model.responded", {
        providerName: "openai",
        responseModel: "gpt-4o",
        usage: { inputTokens: 20, outputTokens: 1 },
      }),
      event("model.responded", {
        providerName: "openai",
        responseModel: "gpt-4o",
        usage: { inputTokens: 30, outputTokens: 1 },
      }),
      event("model.responded", {
        providerName: "openai",
        responseModel: "gpt-4o",
        retryAttempt: 1,
        usage: { inputTokens: 30, outputTokens: 1 },
      }),
    ]);
    expect(rows.map((row) => row.kind)).toEqual(["lead", "lead", "lead", "retry"]);
  });

  it("prices no row on a route that is not billed at a list price", () => {
    const events = [
      event("run.started", { agentId: "chat" }),
      event("model.responded", {
        providerName: "openai",
        responseModel: "gpt-4o",
        usage: { inputTokens: 1000, outputTokens: 100 },
      }),
    ];
    expect(requestLedgerFromTrace(events)[0]?.costUsd).toBeGreaterThan(0);
    const planRows = requestLedgerFromTrace(
      events,
      { inputTokens: 1000, outputTokens: 100 },
      { listPriced: false },
    );
    expect(planRows).toHaveLength(1);
    expect(planRows[0]?.costUsd).toBeUndefined();
    // A gateway turn's billed total has no per-request rows to land on, so no zero-token row takes it.
    const gatewayRows = requestLedgerFromTrace(
      events,
      { inputTokens: 1000, outputTokens: 100, costUsd: 0.5 },
      { listPriced: false },
    );
    expect(gatewayRows).toHaveLength(1);
    expect(gatewayRows[0]?.costUsd).toBeUndefined();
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
