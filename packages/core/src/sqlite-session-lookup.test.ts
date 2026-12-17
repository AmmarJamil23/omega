import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { SqliteMemoryStore } from "./sqlite.js";

const dirs: string[] = [];
afterEach(() => {
  while (dirs.length > 0) {
    rmSync(dirs.pop()!, { recursive: true, force: true });
  }
});

describe("SqliteMemoryStore indexed session record lookup", () => {
  it("retrieves matching session records (top-level and metadata.sessionId) in O(session) time over 5,000 rows", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "omega-sqlite-sess-"));
    dirs.push(dir);
    const store = await SqliteMemoryStore.open(path.join(dir, "mem.db"));
    try {
      for (let i = 0; i < 5000; i += 1) {
        await store.put({
          kind: "episodic",
          scope: "session",
          agentId: "agent-1",
          sessionId: `other-sess-${i % 1000}`,
          content: `Turn payload ${i}`,
          tags: ["conversation"],
          importance: 0.5,
        });
      }
      await store.put({
        kind: "episodic",
        scope: "session",
        agentId: "agent-1",
        sessionId: "target-session",
        content: "Direct sessionId turn",
        tags: ["conversation"],
        importance: 0.6,
      });
      await store.put({
        kind: "semantic",
        scope: "agent",
        agentId: "agent-1",
        content: "Metadata sessionId note",
        tags: ["note"],
        importance: 0.6,
        metadata: { sessionId: "target-session" },
      });

      const t0 = performance.now();
      const allTarget = await store.listSessionRecords("target-session");
      const sessionOnly = await store.listSessionRecords("target-session", "session");
      const elapsedMs = performance.now() - t0;

      expect(allTarget.map((r) => r.content)).toEqual([
        "Direct sessionId turn",
        "Metadata sessionId note",
      ]);
      expect(sessionOnly.map((r) => r.content)).toEqual(["Direct sessionId turn"]);
      expect(elapsedMs).toBeLessThan(50);
    } finally {
      store.close();
    }
  }, 30_000);
});
