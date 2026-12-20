import { describe, expect, it } from "vitest";
import { InMemoryMemoryStore, listProceduralPlaybooks } from "@omega/core";
import { recordClosedLoopActionEpisode } from "./living-memory-hook.js";

const tenant = {
  scope: "workspace" as const,
  workspaceId: "ws-learning-signal",
  agentId: "omega-chat",
  strict: false
};

describe("living-memory reconciliation signals", () => {
  it("does not reconcile a clean multi-step turn, but does reconcile a correction without tools", async () => {
    const store = new InMemoryMemoryStore();
    const clean = await recordClosedLoopActionEpisode({
      memory: store,
      tenant,
      enabled: true,
      task: "Deploy the service",
      agentId: tenant.agentId,
      outcome: "success",
      summary: "Deployed and checked the service.",
      toolResults: [
        { name: "deploy", ok: true },
        { name: "health_check", ok: true }
      ]
    });
    expect(clean.recorded).toBe(true);
    expect(await listProceduralPlaybooks(store, tenant)).toHaveLength(0);

    const correction = await recordClosedLoopActionEpisode({
      memory: store,
      tenant,
      enabled: true,
      task: "Always verify deployments with the health endpoint",
      agentId: tenant.agentId,
      outcome: "success",
      summary: "Understood and will verify deployments with the health endpoint.",
      reconcileSignal: "correction"
    });
    expect(correction.recorded).toBe(true);
    expect(correction.distilledPlaybooks).toBeGreaterThanOrEqual(1);
    expect(await listProceduralPlaybooks(store, tenant)).toHaveLength(2);
  });
});
