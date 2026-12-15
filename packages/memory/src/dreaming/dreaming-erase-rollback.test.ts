// A dream rollback restores the pre-dream state, but never a record the user erased after the dream; and the receipt
// file, which holds the pre-dream records, is sealed under a key derived from the memory store's own data key.
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { verifiablyDeleteMemory } from "../memory-deletion.js";
import { createTenantScopedMemoryStore } from "../memory-tenant-scoped-store.js";
import { FileMemoryStore, InMemoryMemoryStore, type MemoryConnector } from "../stores/memory.js";
import { MEMORY_RETENTION_CLASS_METADATA_KEY } from "../temporal/types.js";
import { DreamingEngine, FileDreamReceiptStore, OMEGA_MEMORY_DREAMING_PROTOCOL } from "./index.js";

const SECRET = "Private note: my bank PIN hint is the dog's birthday";
const DECAYED = "Decayed temporary debug operational log";
const FAST = { verifyAttempts: 1, verifyRetryDelayMs: 0 };
const baseMs = Date.now(); // decay eviction measures disuse against the wall clock
const dreamIso = new Date(baseMs + 60 * 24 * 60 * 60 * 1000).toISOString();
const rollbackIso = new Date(baseMs + 60 * 24 * 60 * 60 * 1000 + 300_000).toISOString();

const tempDirs: string[] = [];
async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), "omega-dream-erase-"));
  tempDirs.push(dir);
  return dir;
}
afterEach(async () => {
  while (tempDirs.length > 0) await rm(tempDirs.pop()!, { recursive: true, force: true });
});

async function seed(store: MemoryConnector): Promise<{ secretId: string; decayedId: string }> {
  const secret = await store.put({
    scope: "workspace",
    workspaceId: "ws",
    kind: "episodic",
    content: SECRET,
    tags: ["personal"],
    importance: 0.9,
  });
  const decayed = await store.put({
    scope: "workspace",
    workspaceId: "ws",
    kind: "procedural",
    content: DECAYED,
    tags: ["debug-tmp"],
    importance: 0.2,
    metadata: { [MEMORY_RETENTION_CLASS_METADATA_KEY]: "operational" },
  });
  return { secretId: secret.id, decayedId: decayed.id };
}

describe("dream rollback after an erase", () => {
  it("FileMemoryStore: the record erased after the dream stays erased; the dream's own change is undone", async () => {
    const dir = await makeTempDir();
    const storeFile = path.join(dir, "memory.json");
    const store = new FileMemoryStore(storeFile);
    const { secretId, decayedId } = await seed(store);

    const engine = new DreamingEngine({ store });
    const receipt = await engine.runDreamCycle({
      now: () => dreamIso,
      decayConfig: { maxUnusedDays: 14 },
    });
    expect(receipt.metrics.decayedEvicted).toBe(1);
    expect((await store.list(undefined, { allTenants: true })).map((r) => r.id)).not.toContain(
      decayedId,
    );

    const erased = await verifiablyDeleteMemory(store, secretId, FAST);
    expect(erased.deleted).toBe(true);

    const result = await engine.rollbackDreamCycle(receipt.dreamId, { now: () => rollbackIso });
    expect(result.restored).toBe(true);
    expect(result.byteExact).toBe(false);

    const reloaded = new FileMemoryStore(storeFile);
    const ids = (await reloaded.list(undefined, { allTenants: true })).map((r) => r.id);
    expect(ids).not.toContain(secretId);
    expect(ids).toContain(decayedId);
    expect(await reloaded.erasedIds()).toContain(secretId);
  });

  it("InMemoryMemoryStore: the record erased after the dream stays erased", async () => {
    const store = new InMemoryMemoryStore();
    const { secretId, decayedId } = await seed(store);
    const engine = new DreamingEngine({ store });
    const receipt = await engine.runDreamCycle({
      now: () => dreamIso,
      decayConfig: { maxUnusedDays: 14 },
    });
    await verifiablyDeleteMemory(store, secretId, FAST);
    expect(await store.erasedIds()).toContain(secretId);

    expect(receipt.metrics.decayedEvicted).toBe(1);
    await engine.rollbackDreamCycle(receipt.dreamId, { now: () => rollbackIso });
    const ids = (await store.list(undefined, { allTenants: true })).map((r) => r.id);
    expect(ids).not.toContain(secretId);
    expect(ids).toContain(decayedId);
  });

  it("a rollback with no erase since the dream is still byte-exact", async () => {
    const dir = await makeTempDir();
    const storeFile = path.join(dir, "memory.json");
    const store = new FileMemoryStore(storeFile);
    await seed(store);
    const before = await readFile(storeFile);
    const engine = new DreamingEngine({ store });
    const receipt = await engine.runDreamCycle({
      now: () => dreamIso,
      decayConfig: { maxUnusedDays: 14 },
    });
    const result = await engine.rollbackDreamCycle(receipt.dreamId, { now: () => rollbackIso });
    expect(result.byteExact).toBe(true);
    expect(Buffer.compare(await readFile(storeFile), before)).toBe(0);
  });
});

describe("dream receipt file encryption", () => {
  it("is sealed under the store's key, holds no record text, and opens again for a new engine", async () => {
    const dir = await makeTempDir();
    const storeFile = path.join(dir, "memory.json");
    const store = new FileMemoryStore(storeFile);
    const { decayedId } = await seed(store);
    const receipt = await new DreamingEngine({ store }).runDreamCycle({
      now: () => dreamIso,
      decayConfig: { maxUnusedDays: 14 },
    });

    const raw = await readFile(`${storeFile}.dreams.json`, "utf8");
    expect(raw).not.toContain(SECRET);
    expect(raw).not.toContain(DECAYED);
    expect(raw).not.toContain(decayedId);
    expect(JSON.parse(raw)).toHaveProperty("omegaDreamReceiptsEncrypted", 1);

    const reopened = new FileMemoryStore(storeFile);
    const engine = new DreamingEngine({ store: reopened });
    expect((await engine.history()).map((r) => r.dreamId)).toEqual([receipt.dreamId]);
    const result = await engine.rollbackDreamCycle(receipt.dreamId, { now: () => rollbackIso });
    expect(result.restored).toBe(true);
    expect((await reopened.list(undefined, { allTenants: true })).map((r) => r.id)).toContain(
      decayedId,
    );
  });

  it("a receipt store keyed by a tenant view seals under the view's store's key", async () => {
    const dir = await makeTempDir();
    const storeFile = path.join(dir, "memory.json");
    const store = new FileMemoryStore(storeFile);
    await seed(store);
    const view = createTenantScopedMemoryStore(
      store,
      { orgId: "org_a", workspaceId: "ws" },
      { tenancy: "multi-tenant" },
    );
    const receiptFile = path.join(dir, "view-dreams.json");
    const viaView = new FileDreamReceiptStore(receiptFile, { keyStore: view });
    const receipt = await new DreamingEngine({
      store,
      receiptStore: new FileDreamReceiptStore(receiptFile, { keyStore: store }),
    }).runDreamCycle({ now: () => dreamIso, decayConfig: { maxUnusedDays: 14 } });
    expect(JSON.parse(await readFile(receiptFile, "utf8"))).toHaveProperty(
      "omegaDreamReceiptsEncrypted",
      1,
    );
    expect((await viaView.list()).map((r) => r.dreamId)).toEqual([receipt.dreamId]);
  });

  it("does not open under another store's key", async () => {
    const dir = await makeTempDir();
    const storeFile = path.join(dir, "memory.json");
    const store = new FileMemoryStore(storeFile);
    await seed(store);
    await new DreamingEngine({ store }).runDreamCycle({
      now: () => dreamIso,
      decayConfig: { maxUnusedDays: 14 },
    });

    const other = new FileMemoryStore(path.join(dir, "other.json"));
    await other.put({
      scope: "workspace",
      workspaceId: "ws",
      content: "other store",
      tags: [],
      importance: 0.5,
    });
    const foreign = new FileDreamReceiptStore(`${storeFile}.dreams.json`, { keyStore: other });
    await expect(foreign.list()).rejects.toMatchObject({
      name: "MemoryFileKeyError",
      code: "key_mismatch",
    });
    await expect(
      new FileDreamReceiptStore(`${storeFile}.dreams.json`).list(),
    ).rejects.toMatchObject({ code: "key_missing" });
  });

  it("reads a clear-text receipt file from an earlier release and seals it on the next save", async () => {
    const dir = await makeTempDir();
    const storeFile = path.join(dir, "memory.json");
    const store = new FileMemoryStore(storeFile);
    await seed(store);
    const receiptFile = `${storeFile}.dreams.json`;
    const legacy = new FileDreamReceiptStore(receiptFile);
    const receipt = await new DreamingEngine({ store, receiptStore: legacy }).runDreamCycle({
      now: () => dreamIso,
      decayConfig: { maxUnusedDays: 14 },
    });
    expect(await readFile(receiptFile, "utf8")).toContain(
      `"protocol": "${OMEGA_MEMORY_DREAMING_PROTOCOL}"`,
    );

    const sealed = new FileDreamReceiptStore(receiptFile, { keyStore: store });
    expect((await sealed.list()).map((r) => r.dreamId)).toEqual([receipt.dreamId]);
    await sealed.save((await sealed.get(receipt.dreamId))!);
    const raw = await readFile(receiptFile, "utf8");
    expect(JSON.parse(raw)).toHaveProperty("omegaDreamReceiptsEncrypted", 1);
    expect(raw).not.toContain(DECAYED);
    expect((await sealed.get(receipt.dreamId))?.dreamId).toBe(receipt.dreamId);
  });

  it("a store with encryption off keeps a clear-text receipt file", async () => {
    const dir = await makeTempDir();
    const storeFile = path.join(dir, "memory.json");
    const store = new FileMemoryStore(storeFile, { encryption: false });
    await seed(store);
    await new DreamingEngine({ store }).runDreamCycle({
      now: () => dreamIso,
      decayConfig: { maxUnusedDays: 14 },
    });
    const parsed = JSON.parse(await readFile(`${storeFile}.dreams.json`, "utf8")) as {
      protocol?: string;
    };
    expect(parsed.protocol).toBe(OMEGA_MEMORY_DREAMING_PROTOCOL);
  });
});
