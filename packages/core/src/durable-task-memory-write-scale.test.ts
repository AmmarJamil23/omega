import { describe, expect, it } from "vitest";
import { InMemoryMemoryStore } from "@omega/memory/stores";
import {
  InMemoryOmegaDurableTaskJournalStore,
  InMemoryOmegaDurableTaskMemoryRollbackBundleStore,
  applyOmegaDurableTaskMemoryWriteStep,
  compensateOmegaDurableTaskEpoch,
  createContextLease,
  createOmegaDurableTaskMemoryWriteCompensator
} from "./index.js";

describe("durable memory_write scoped rollback and scaling", () => {
  it("compensating one agent's durable memory_write removes only that write and preserves other agents' writes", async () => {
    const memory = new InMemoryMemoryStore({ embedder: null, selector: null });
    const journalA = new InMemoryOmegaDurableTaskJournalStore();
    const journalB = new InMemoryOmegaDurableTaskJournalStore();
    const rollbackStore = new InMemoryOmegaDurableTaskMemoryRollbackBundleStore();

    const seed = await memory.put({
      scope: "workspace",
      kind: "semantic",
      workspaceId: "ws-shared",
      orgId: "org-a",
      content: "baseline shared fact",
      tags: ["seed"],
      importance: 0.8
    });

    const leaseA = createContextLease({
      id: "lease-a",
      issuer: { id: "lead", kind: "agent", name: "lead" },
      holder: { id: "agent-a", agentId: "agent-a", kind: "agent", name: "agent-a" },
      purpose: "write fact a",
      scope: "workspace",
      refs: [{ kind: "memory", id: seed.id }],
      permissions: ["read", "write_back"],
      createdAt: "2026-12-13T09:00:00.000Z",
      expiresAt: "2027-01-01T00:00:00.000Z"
    });
    const leaseB = createContextLease({
      id: "lease-b",
      issuer: { id: "lead", kind: "agent", name: "lead" },
      holder: { id: "agent-b", agentId: "agent-b", kind: "agent", name: "agent-b" },
      purpose: "write fact b",
      scope: "workspace",
      refs: [{ kind: "memory", id: seed.id }],
      permissions: ["read", "write_back"],
      createdAt: "2026-12-13T09:00:00.000Z",
      expiresAt: "2027-01-01T00:00:00.000Z"
    });

    const receiptA = await applyOmegaDurableTaskMemoryWriteStep({
      taskId: "task-a",
      epochId: "epoch-a",
      stepId: "step-a",
      journal: journalA,
      memory,
      rollbackStore,
      lease: leaseA,
      actorAgentId: "agent-a",
      at: "2026-12-13T10:00:00.000Z",
      record: {
        scope: "workspace",
        kind: "semantic",
        workspaceId: "ws-shared",
        orgId: "org-a",
        content: "agent-a durable record",
        tags: ["a"],
        importance: 0.7
      }
    });
    const receiptB = await applyOmegaDurableTaskMemoryWriteStep({
      taskId: "task-b",
      epochId: "epoch-b",
      stepId: "step-b",
      journal: journalB,
      memory,
      rollbackStore,
      lease: leaseB,
      actorAgentId: "agent-b",
      at: "2026-12-13T10:00:01.000Z",
      record: {
        scope: "workspace",
        kind: "semantic",
        workspaceId: "ws-shared",
        orgId: "org-b",
        content: "agent-b durable record",
        tags: ["b"],
        importance: 0.7
      }
    });

    expect(receiptA.status).toBe("succeeded");
    expect(receiptB.status).toBe("succeeded");
    // Tenant B's receipt never carries Tenant A's records.
    expect(receiptB.rollbackBundle?.records ?? []).toEqual([]);

    const plain = await memory.put({
      scope: "workspace",
      kind: "semantic",
      workspaceId: "ws-shared",
      orgId: "org-c",
      content: "plain concurrent write",
      tags: ["plain"],
      importance: 0.6
    });

    // Compensate ONLY agent-a's step.
    const comp = await compensateOmegaDurableTaskEpoch({
      taskId: "task-a",
      epochId: "epoch-a",
      journal: journalA,
      compensate: createOmegaDurableTaskMemoryWriteCompensator({
        memory,
        rollbackStore,
        actorAgentId: "agent-a"
      })
    });
    expect(comp.compensated).toBe(1);

    // Agent-a's write is gone, while seed, agent-b, and plain remain intact.
    const remainingIds = (await memory.list()).map((r) => r.id);
    expect(remainingIds).not.toContain(receiptA.memoryRecord!.id);
    expect(remainingIds).toContain(seed.id);
    expect(remainingIds).toContain(receiptB.memoryRecord!.id);
    expect(remainingIds).toContain(plain.id);
  });

  it("keeps per-write latency flat and operation log linear across 2,000 sequential durable writes", async () => {
    const memory = new InMemoryMemoryStore({ embedder: null, selector: null });
    const journal = new InMemoryOmegaDurableTaskJournalStore();
    const rollbackStore = new InMemoryOmegaDurableTaskMemoryRollbackBundleStore();

    const seed = await memory.put({
      scope: "workspace",
      kind: "semantic",
      workspaceId: "ws-scale",
      content: "seed",
      tags: ["seed"],
      importance: 0.5
    });
    const lease = createContextLease({
      id: "lease-scale",
      issuer: { id: "lead", kind: "agent", name: "lead" },
      holder: { id: "worker", agentId: "worker", kind: "agent", name: "worker" },
      purpose: "scale writes",
      scope: "workspace",
      refs: [{ kind: "memory", id: seed.id }],
      permissions: ["read", "write_back"],
      createdAt: "2026-12-13T09:00:00.000Z",
      expiresAt: "2027-01-01T00:00:00.000Z"
    });

    const runBatch = async (start: number, count: number): Promise<number> => {
      const t0 = performance.now();
      for (let i = start; i < start + count; i += 1) {
        const res = await applyOmegaDurableTaskMemoryWriteStep({
          taskId: "task-scale",
          epochId: "epoch-scale",
          stepId: "step-" + i,
          journal,
          memory,
          rollbackStore,
          lease,
          actorAgentId: "worker",
          at: "2026-12-13T10:00:00.000Z",
          record: {
            scope: "workspace",
            kind: "semantic",
            workspaceId: "ws-scale",
            content: "fact " + i,
            tags: ["scale"],
            importance: 0.5
          }
        });
        expect(res.status).toBe("succeeded");
      }
      return (performance.now() - t0) / count;
    };

    const msFirst50 = await runBatch(0, 50);
    await runBatch(50, 1900);
    const msLast50 = await runBatch(1950, 50);

    // Per-write time stays flat (within 2x of first 50, with small floor for sub-ms fast runs).
    expect(msLast50).toBeLessThanOrEqual(Math.max(msFirst50 * 2, msFirst50 + 2.0));

    // Operation log grows strictly linearly (~1 put op per write, no O(W^2) snapshot.create ops).
    const ops = await memory.listOperations({ limit: 10_000 });
    expect(ops.length).toBeLessThanOrEqual(2050);
  }, 60_000);
});
