import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { DreamingEngine, recordOperationalLesson, type MemoryRecord } from "@omega/memory";
import { SqliteMemoryStore } from "./index.js";

// A dream rollback restores the records the dream purged. It may lift only the erased-list entries the dream's own purge wrote
// (an expired record, erased with redactContent); a record the user erased after the dream stays erased. The names are synthetic.

type RollbackPatch = {
  readonly deleteIds: readonly string[];
  readonly restoreUpdated: readonly { readonly id: string; readonly before: MemoryRecord; readonly afterSha256?: string }[];
  readonly restorePurged: readonly MemoryRecord[];
  readonly liftErasedIds?: readonly string[];
};
const applyDreamRollback = (store: SqliteMemoryStore, patch: RollbackPatch) =>
  ((store as unknown as Record<symbol, (patch: RollbackPatch) => Promise<{ readonly skippedRecordIds: readonly string[] }>>)[Symbol.for("omega.memory.applyDreamRollback")]!).call(store, patch);

async function withStore<T>(run: (store: SqliteMemoryStore) => Promise<T>): Promise<T> {
  const dir = await mkdtemp(join(tmpdir(), "omega-sqlite-dream-rollback-"));
  const store = await SqliteMemoryStore.open(join(dir, "memory.db"));
  try {
    return await run(store);
  } finally {
    store.close();
    await rm(dir, { recursive: true, force: true });
  }
}

describe("SqliteMemoryStore dream rollback and the erased list", () => {
  it("a record the dream pruned and the user erased after the dream is skipped, stays absent and stays listed", async () => {
    await withStore(async (store) => {
      const record = await store.put({ scope: "workspace", workspaceId: "ws", content: "ERASED_AFTER_DREAM_CANARY", tags: [], importance: 0.5 });
      expect(await store.delete(record.id)).toBe(true); // the dream's duplicate prune: a plain delete, no erased-list entry
      expect((await store.erasedIds()).includes(record.id)).toBe(false);
      await store.delete(record.id, { redactContent: true }); // the user's erase after the dream lists the absent id
      expect((await store.erasedIds()).includes(record.id)).toBe(true);

      const result = await applyDreamRollback(store, { deleteIds: [], restoreUpdated: [], restorePurged: [record], liftErasedIds: [] });

      expect(result.skippedRecordIds).toEqual([record.id]);
      expect((await store.list(undefined, { allTenants: true })).some((entry) => entry.id === record.id)).toBe(false);
      expect((await store.erasedIds()).includes(record.id)).toBe(true);
    });
  });

  it("an undo without the lift list (written before it existed) lifts no erased-list entry", async () => {
    await withStore(async (store) => {
      const record = await store.put({ scope: "workspace", workspaceId: "ws", content: "legacy undo", tags: [], importance: 0.5 });
      await store.delete(record.id, { redactContent: true });

      const result = await applyDreamRollback(store, { deleteIds: [], restoreUpdated: [], restorePurged: [record] });

      expect(result.skippedRecordIds).toEqual([record.id]);
      expect((await store.erasedIds()).includes(record.id)).toBe(true);
    });
  });

  it("a record the dream's own purge erased (expired) comes back and leaves the erased list", async () => {
    await withStore(async (store) => {
      const record = await store.put({ scope: "workspace", workspaceId: "ws", content: "expired lesson", tags: [], importance: 0.5 });
      await store.delete(record.id, { redactContent: true }); // purgeExpired erases with redactContent

      const result = await applyDreamRollback(store, { deleteIds: [], restoreUpdated: [], restorePurged: [record], liftErasedIds: [record.id] });

      expect(result.skippedRecordIds).toEqual([]);
      expect((await store.list(undefined, { allTenants: true })).map((entry) => entry.id)).toContain(record.id);
      expect((await store.erasedIds()).includes(record.id)).toBe(false);
    });
  });

  it("a pruned record nobody erased comes back", async () => {
    await withStore(async (store) => {
      const record = await store.put({ scope: "workspace", workspaceId: "ws", content: "duplicate", tags: [], importance: 0.5 });
      await store.delete(record.id);

      const result = await applyDreamRollback(store, { deleteIds: [], restoreUpdated: [], restorePurged: [record], liftErasedIds: [] });

      expect(result.skippedRecordIds).toEqual([]);
      expect((await store.list(undefined, { allTenants: true })).map((entry) => entry.id)).toContain(record.id);
    });
  });

  it("through the dreaming engine: a record the dream's expired purge erased and the user erases again after the dream stays erased on rollback", async () => {
    await withStore(async (store) => {
      const baseMs = Date.now();
      await store.put({ scope: "workspace", workspaceId: "ws-exp", content: "kept note", tags: [], importance: 0.6 });
      const expired = await recordOperationalLesson(
        store,
        { agentId: "agent-exp", workspaceId: "ws-exp", content: "AVOID: EXPIRED_THEN_ERASED_CANARY", tags: ["expired"], importance: 0.5 },
        { now: () => baseMs, ttlMs: 10 * 24 * 60 * 60 * 1000 }
      );
      const engine = new DreamingEngine({ store });
      const receipt = await engine.runDreamCycle({ now: () => new Date(baseMs + 60 * 24 * 60 * 60 * 1000).toISOString(), decayConfig: { maxUnusedDays: 14 } });
      expect(receipt.undo?.erasedByDreamRecordIds).toEqual([expired.record.id]);

      await store.delete(expired.record.id, { redactContent: true }); // the user's erase after the dream (the id is already absent and listed)
      await engine.rollbackDreamCycle(receipt.dreamId, { now: () => new Date(baseMs + 60 * 24 * 60 * 60 * 1000 + 60_000).toISOString() });

      const after = await store.list(undefined, { allTenants: true });
      expect(after.some((entry) => entry.id === expired.record.id)).toBe(false);
      expect(after.some((entry) => entry.content.includes("EXPIRED_THEN_ERASED_CANARY"))).toBe(false);
      expect((await store.erasedIds()).includes(expired.record.id)).toBe(true);
    });
  });

  it("through the dreaming engine: without a later erase, the rollback brings the expired record back", async () => {
    await withStore(async (store) => {
      const baseMs = Date.now();
      await store.put({ scope: "workspace", workspaceId: "ws-exp", content: "kept note", tags: [], importance: 0.6 });
      const expired = await recordOperationalLesson(
        store,
        { agentId: "agent-exp", workspaceId: "ws-exp", content: "AVOID: expired lesson", tags: ["expired"], importance: 0.5 },
        { now: () => baseMs, ttlMs: 10 * 24 * 60 * 60 * 1000 }
      );
      const engine = new DreamingEngine({ store });
      const receipt = await engine.runDreamCycle({ now: () => new Date(baseMs + 60 * 24 * 60 * 60 * 1000).toISOString(), decayConfig: { maxUnusedDays: 14 } });
      expect(receipt.metrics.expiredPurged).toBe(1);

      await engine.rollbackDreamCycle(receipt.dreamId, { now: () => new Date(baseMs + 60 * 24 * 60 * 60 * 1000 + 60_000).toISOString() });

      expect((await store.list(undefined, { allTenants: true })).some((entry) => entry.id === expired.record.id)).toBe(true);
      expect((await store.erasedIds()).includes(expired.record.id)).toBe(false);
    });
  });
});
