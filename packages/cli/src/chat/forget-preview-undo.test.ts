import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { FileMemoryStore } from "@omega/memory";
import { createMemoryTransparencySlashCommand } from "./memory-transparency-surface.js";
import {
  planForgetTargets,
  rememberVerifiedUserFact,
  searchProjectMemoryRecords,
  type MemoryProjectScope
} from "./memory-operator.js";
import { resolveTuiSlash } from "./tui/slash.js";
import type { ChatCommandIo } from "./types.js";

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

function makeScope(): MemoryProjectScope {
  return { projectId: "proj-forget", sessionId: "sess-forget", agentId: "chat" };
}

function makeIo(confirmResult?: boolean) {
  const chunks: string[] = [];
  let confirmCalls = 0;
  const io: ChatCommandIo = {
    stdout: { write: (t: string) => { chunks.push(t); return true; } },
    ...(confirmResult !== undefined
      ? {
          confirm: async () => {
            confirmCalls += 1;
            return confirmResult;
          }
        }
      : {})
  };
  return { io, text: () => chunks.join(""), clear: () => { chunks.length = 0; }, confirmCalls: () => confirmCalls };
}

describe("/forget exact /recall parity, preview + confirmation, --yes, and undo", () => {
  it("erases only the exact /recall match, previews before erasing, and restores on /forget undo", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "omega-forget-forget-"));
    roots.push(dir);
    const storeFile = path.join(dir, "memory.json");
    const store = new FileMemoryStore(storeFile);
    const scope = makeScope();

    await rememberVerifiedUserFact(store, "Apple boxes need green labels", scope, "user");
    await rememberVerifiedUserFact(store, "Pear crates need blue labels", scope, "user");
    await rememberVerifiedUserFact(store, "Store bananas upright", scope, "user");
    // Cascade probe: unrelated lesson sharing 3 words ("Apple", "boxes", "need") with the erased fact.
    await store.put({
      scope: "workspace",
      workspaceId: scope.projectId,
      agentId: scope.agentId,
      kind: "procedural",
      content: "Apple boxes need stacking",
      tags: ["lesson"],
      importance: 0.7,
      metadata: { source: "dreaming-engine" }
    });

    // Strict /recall parity: /forget targets MUST be a subset of /recall results.
    const recalled = await searchProjectMemoryRecords(store, "green labels", scope);
    const recalledIds = new Set(recalled.map((r) => r.id));
    const plan = await planForgetTargets(store, "green labels", scope);
    expect(plan.all.map((r) => r.content)).toEqual(["Apple boxes need green labels"]);
    for (const target of plan.all) {
      expect(recalledIds.has(target.id)).toBe(true);
    }

    // Preview without --yes erases NOTHING.
    const cap = makeIo();
    const cmd = createMemoryTransparencySlashCommand({
      io: cap.io,
      json: false,
      memory: store,
      projectId: scope.projectId,
      sessionId: scope.sessionId,
      agentId: scope.agentId
    });
    await cmd.run("/forget green labels", undefined as never);
    expect(cap.text()).toContain("preview");
    expect(cap.text()).toContain("Apple boxes need green labels");
    expect(cap.text()).not.toContain("Pear crates need blue labels");
    expect((await store.list("workspace")).length).toBe(4);

    // /forget confirm executes the previewed erase, leaving blue labels and the unrelated lesson intact.
    cap.clear();
    await cmd.run("/forget confirm", undefined as never);
    const afterErase = (await store.list("workspace")).map((r) => r.content);
    expect(afterErase).not.toContain("Apple boxes need green labels");
    expect(afterErase).toContain("Pear crates need blue labels");
    expect(afterErase).toContain("Store bananas upright");
    expect(afterErase).toContain("Apple boxes need stacking");

    // Persistence across fresh FileMemoryStore reload.
    const reloaded = new FileMemoryStore(storeFile);
    expect((await reloaded.list("workspace")).map((r) => r.content)).not.toContain("Apple boxes need green labels");

    // /forget undo restores the erased fact.
    cap.clear();
    await cmd.run("/forget undo", undefined as never);
    expect(cap.text()).toContain("Restored 1 forgotten fact");
    expect((await store.list("workspace")).map((r) => r.content)).toContain("Apple boxes need green labels");
  });

  it("asks interactive io.confirm before erasing and aborts on decline", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "omega-forget-confirm-"));
    roots.push(dir);
    const store = new FileMemoryStore(path.join(dir, "memory.json"));
    const scope = makeScope();
    await rememberVerifiedUserFact(store, "Apple boxes need green labels", scope, "user");

    const declineIo = makeIo(false);
    const cmdDecline = createMemoryTransparencySlashCommand({
      io: declineIo.io,
      json: false,
      memory: store,
      projectId: scope.projectId,
      sessionId: scope.sessionId,
      agentId: scope.agentId
    });
    await cmdDecline.run("/forget green labels", undefined as never);
    expect(declineIo.confirmCalls()).toBe(1);
    expect(declineIo.text()).toContain("Cancelled");
    expect((await store.list("workspace")).length).toBe(1);

    const approveIo = makeIo(true);
    const cmdApprove = createMemoryTransparencySlashCommand({
      io: approveIo.io,
      json: false,
      memory: store,
      projectId: scope.projectId,
      sessionId: scope.sessionId,
      agentId: scope.agentId
    });
    await cmdApprove.run("/forget green labels", undefined as never);
    expect(approveIo.confirmCalls()).toBe(1);
    expect((await store.list("workspace")).length).toBe(0);
  });

  it("parses TUI /forget --yes, confirm, cancel, undo, and dedicated /help forget", () => {
    expect(resolveTuiSlash("/forget green labels --yes")).toEqual({ kind: "forget", query: "green labels", yes: true });
    expect(resolveTuiSlash("/forget confirm")).toEqual({ kind: "forget", confirm: true });
    expect(resolveTuiSlash("/forget cancel")).toEqual({ kind: "forget", cancel: true });
    expect(resolveTuiSlash("/forget undo")).toEqual({ kind: "forget", undo: true });
    const helpAction = resolveTuiSlash("/help forget");
    expect(helpAction.kind).toBe("usage");
    if (helpAction.kind === "usage") {
      expect(helpAction.command).toBe("/forget");
      expect(helpAction.text).toContain("--yes");
      expect(helpAction.text).toContain("undo");
    }
  });
});
