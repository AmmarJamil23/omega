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
  it("keeps terminal records younger than the minimum age past the cap, and prunes old ones once over it", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "omega-journal-evict-"));
    dirs.push(dir);
    const young = path.join(dir, "young.json");
    const store = new FileOmegaDurableTaskJournalStore(young, { maxTerminalRecords: 10 });
    for (let i = 0; i < 30; i += 1) {
      await store.save({ taskId: `run-${i % 3}`, epochId: "e1", stepId: `s-${i}`, idempotencyKey: `y-${i}`, stepKind: "activity", status: "succeeded", result: i });
    }
    // A run that resumes after a crash still finds every call it made: nothing young enough to replay is pruned.
    expect(await new FileOmegaDurableTaskJournalStore(young).list()).toHaveLength(30);

    const old = path.join(dir, "old.json");
    const ageing = new FileOmegaDurableTaskJournalStore(old, { maxTerminalRecords: 10, minTerminalRecordAgeMs: 0 });
    for (let i = 0; i < 30; i += 1) {
      await ageing.save({ taskId: "run", epochId: "e1", stepId: `s-${i}`, idempotencyKey: `o-${i}`, stepKind: "activity", status: "succeeded", result: i });
    }
    await ageing.save({ taskId: "live", epochId: "e1", stepId: "s", idempotencyKey: "live", stepKind: "activity", status: "started" });
    const kept = await new FileOmegaDurableTaskJournalStore(old).list();
    expect(kept.length).toBeLessThan(30);
    expect(kept.some((record) => record.idempotencyKey === "live")).toBe(true);
    expect(kept.some((record) => record.idempotencyKey === "o-29")).toBe(true);
  });

  it("concurrent get, list and save on one instance, while another instance appends, never lose or misread records", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "omega-journal-race-"));
    dirs.push(dir);
    const file = path.join(dir, "journal.json");
    const local = new FileOmegaDurableTaskJournalStore(file);
    const remote = new FileOmegaDurableTaskJournalStore(file);
    const record = (key: string, status: "started" | "succeeded") => ({
      taskId: "t", epochId: "e1", stepId: key, idempotencyKey: key, stepKind: "activity" as const, status,
      ...(status === "succeeded" ? { result: "x".repeat(64) } : {})
    });
    for (let round = 0; round < 40; round += 1) {
      await remote.save(record(`r-${round}`, "succeeded"));
      await Promise.all([
        local.get(`r-${round}`),
        local.save(record(`l-${round}`, "started")).then(() => local.save(record(`l-${round}`, "succeeded"))),
        local.list(),
        local.get(`l-${round}`),
        local.list({ taskId: "t" })
      ]);
    }
    await remote.save(record("r-last", "succeeded"));
    expect((await local.get("r-last"))?.status).toBe("succeeded");
    expect(await local.list()).toHaveLength(81);
    const reopened = await new FileOmegaDurableTaskJournalStore(file).list();
    expect(reopened).toHaveLength(81);
    expect(reopened.filter((item) => item.idempotencyKey.startsWith("l-")).every((item) => item.status === "succeeded")).toBe(true);
  });
  it("a torn last line (a writer stopped mid-append) is skipped on load and the next save leaves the file whole", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "omega-journal-torn-"));
    dirs.push(dir);
    const file = path.join(dir, "journal.json");
    const writer = new FileOmegaDurableTaskJournalStore(file);
    await writer.save({ taskId: "t", epochId: "e1", stepId: "a", idempotencyKey: "a", stepKind: "activity", status: "succeeded", result: 1 });
    const whole = await readFile(file, "utf8");
    await writeFile(file, `${whole}${whole.slice(0, Math.floor(whole.length / 2))}`, "utf8");
    const reader = new FileOmegaDurableTaskJournalStore(file);
    expect((await reader.get("a"))?.status).toBe("succeeded");
    await reader.save({ taskId: "t", epochId: "e1", stepId: "b", idempotencyKey: "b", stepKind: "activity", status: "succeeded", result: 2 });
    const reopened = new FileOmegaDurableTaskJournalStore(file);
    expect((await reopened.list()).map((record) => record.idempotencyKey).sort()).toEqual(["a", "b"]);
    expect((await readFile(file, "utf8")).endsWith("\n")).toBe(true);

    // A file whose only line is torn loads as empty.
    const lone = path.join(dir, "lone.json");
    await writeFile(lone, whole.slice(0, Math.floor(whole.length / 2)), "utf8");
    expect(await new FileOmegaDurableTaskJournalStore(lone).list()).toEqual([]);
  });

});
