import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  FileOmegaDurableTaskJournalStore,
  createOmegaDurableTaskJournalRecord
} from "./durable-task-journal-store.js";

const dirs: string[] = [];
afterEach(async () => {
  for (const dir of dirs.splice(0)) {
    await rm(dir, { recursive: true, force: true });
  }
});

describe("FileOmegaDurableTaskJournalStore — append-only JSONL, legacy migration, pruning, and O(1) scale", () => {
  it("transparently reads and migrates legacy v1 JSON files without losing any records", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "omega-journal-legacy-"));
    dirs.push(dir);
    const file = path.join(dir, "journal.json");

    const r1 = createOmegaDurableTaskJournalRecord({
      taskId: "task-legacy",
      epochId: "e1",
      stepId: "s1",
      idempotencyKey: "k-legacy-1",
      stepKind: "activity",
      status: "succeeded",
      result: { ok: true }
    });
    // Write legacy v1 pretty-printed JSON format
    await writeFile(file, JSON.stringify({ version: 1, records: [r1] }, null, 2) + "\n", "utf8");

    const store = new FileOmegaDurableTaskJournalStore(file);
    const loaded = await store.get("k-legacy-1");
    expect(loaded?.result).toEqual({ ok: true });

    // Saving a new record migrates the file to JSONL while keeping legacy records
    await store.save({
      taskId: "task-new",
      epochId: "e1",
      stepId: "s2",
      idempotencyKey: "k-new-2",
      stepKind: "activity",
      status: "succeeded",
      result: { ok: 2 }
    });

    // Fresh store instance reads both legacy and new records
    const reopened = new FileOmegaDurableTaskJournalStore(file);
    expect((await reopened.get("k-legacy-1"))?.result).toEqual({ ok: true });
    expect((await reopened.get("k-new-2"))?.result).toEqual({ ok: 2 });
    const rawLines = (await readFile(file, "utf8")).trim().split("\n");
    expect(rawLines).toHaveLength(2);
  });

  it("prunes terminal records of finished runs while preserving active started records", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "omega-journal-prune-"));
    dirs.push(dir);
    const file = path.join(dir, "journal.json");
    const store = new FileOmegaDurableTaskJournalStore(file);

    await store.save({
      taskId: "run-done",
      epochId: "e1",
      stepId: "s1",
      idempotencyKey: "k1",
      stepKind: "activity",
      status: "succeeded",
      result: "ok"
    });
    await store.save({
      taskId: "run-active",
      epochId: "e1",
      stepId: "s1",
      idempotencyKey: "k2",
      stepKind: "activity",
      status: "started"
    });

    const pruned = await store.prune({ taskId: "run-done" });
    expect(pruned).toBe(1);
    expect(await store.get("k1")).toBeUndefined();
    expect((await store.get("k2"))?.status).toBe("started");

    const reopened = new FileOmegaDurableTaskJournalStore(file);
    expect(await reopened.list()).toHaveLength(1);
  });

  it("syncs concurrent appends from a second store instance incrementally", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "omega-journal-sync-"));
    dirs.push(dir);
    const file = path.join(dir, "journal.json");
    const writerA = new FileOmegaDurableTaskJournalStore(file);
    const writerB = new FileOmegaDurableTaskJournalStore(file);

    await writerA.save({
      taskId: "t1",
      epochId: "e1",
      stepId: "s1",
      idempotencyKey: "k-a",
      stepKind: "activity",
      status: "succeeded",
      result: "from-a"
    });
    expect((await writerB.get("k-a"))?.result).toBe("from-a");

    await writerB.save({
      taskId: "t1",
      epochId: "e1",
      stepId: "s2",
      idempotencyKey: "k-b",
      stepKind: "activity",
      status: "succeeded",
      result: "from-b"
    });
    expect((await writerA.get("k-b"))?.result).toBe("from-b");
  });

  it("keeps per-tool-call journal latency flat (within 2x) between 100 and 20,000 records", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "omega-journal-scale-"));
    dirs.push(dir);

    const seed = async (file: string, count: number) => {
      const lines: string[] = [];
      const payload = "x".repeat(256);
      for (let i = 0; i < count; i += 1) {
        const rec = createOmegaDurableTaskJournalRecord({
          taskId: `t-${i % 100}`,
          epochId: "e1",
          stepId: `s-${i}`,
          idempotencyKey: `seed-${i}`,
          stepKind: "activity",
          status: "succeeded",
          result: payload
        });
        lines.push(JSON.stringify(rec));
      }
      await writeFile(file, lines.join("\n") + "\n", "utf8");
    };

    const smallFile = path.join(dir, "small.json");
    const largeFile = path.join(dir, "large.json");
    await seed(smallFile, 100);
    await seed(largeFile, 20_000);

    const smallStore = new FileOmegaDurableTaskJournalStore(smallFile);
    const largeStore = new FileOmegaDurableTaskJournalStore(largeFile);
    // Warm initial load
    await smallStore.get("seed-0");
    await largeStore.get("seed-0");

    const measure = async (store: FileOmegaDurableTaskJournalStore, prefix: string): Promise<number> => {
      const t0 = performance.now();
      for (let i = 0; i < 20; i += 1) {
        const key = `${prefix}-${i}`;
        await store.get(key);
        await store.save({
          taskId: "bench",
          epochId: "e1",
          stepId: `s-${i}`,
          idempotencyKey: key,
          stepKind: "activity",
          status: "started"
        });
        await store.save({
          taskId: "bench",
          epochId: "e1",
          stepId: `s-${i}`,
          idempotencyKey: key,
          stepKind: "activity",
          status: "succeeded",
          result: "ok"
        });
      }
      return performance.now() - t0;
    };

    const smallMs = await measure(smallStore, "small");
    const largeMs = await measure(largeStore, "large");
    // O(1) append + in-memory index: 20,000-record file must stay fast and within 2x (+small jitter allowance) of 100-record file
    expect(largeMs).toBeLessThan(Math.max(smallMs * 2.5, smallMs + 100));
    expect(largeMs / 20).toBeLessThan(20); // < 20ms per tool call even at 20k records
  }, 30_000);

  it("serializes concurrent in-process save/get/list without double-advancing lastSize past EOF", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "omega-journal-race-"));
    tempDirs.push(dir);
    const filePath = path.join(dir, "journal.json");

    const store = new FileOmegaDurableTaskJournalStore(filePath);
    await store.save({
      taskId: "t-race",
      epochId: "e1",
      stepId: "seed",
      idempotencyKey: "race-seed",
      stepKind: "activity",
      status: "succeeded",
      result: "ok"
    });

    // Hammer concurrent saves interleaved with concurrent gets/lists on the same instance.
    // Without an in-process mutex covering save() + appendUnlocked(), a concurrent get()
    // can stat/read a newly appended line before appendUnlocked() increments lastSize,
    // pushing lastSize past EOF and blinding the store to subsequent external appends.
    const ops: Array<Promise<unknown>> = [];
    for (let i = 0; i < 20; i += 1) {
      ops.push(
        store.save({
          taskId: "t-race",
          epochId: "e1",
          stepId: `s-${i}`,
          idempotencyKey: `race-${i}`,
          stepKind: "activity",
          status: "succeeded",
          result: i
        }),
        store.get("race-seed"),
        store.list({ taskId: "t-race" })
      );
    }
    await Promise.all(ops);

    // Now append a new record from an independent store instance (simulating another process).
    const external = new FileOmegaDurableTaskJournalStore(filePath);
    await external.save({
      taskId: "t-race",
      epochId: "e1",
      stepId: "external-step",
      idempotencyKey: "race-external",
      stepKind: "activity",
      status: "succeeded",
      result: "from-external"
    });

    // The original store must observe the externally appended record immediately.
    const seen = await store.get("race-external");
    expect(seen?.result).toBe("from-external");
    const all = await store.list({ taskId: "t-race" });
    expect(all.length).toBe(22);
  });
});
