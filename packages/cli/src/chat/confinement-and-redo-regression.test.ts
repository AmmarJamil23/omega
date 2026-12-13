import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { directoryTrustAutoApprovalGate, recordDirectoryTrustDecision } from "./directory-trust.js";
import { createEditHistorySlashCommands } from "./edit-history-surface.js";

describe("shell confinement auto-approval gate and /redo rewind restore", () => {
  const dirs: string[] = [];
  afterEach(() => {
    while (dirs.length > 0) rmSync(dirs.pop()!, { recursive: true, force: true });
  });

  it("withholds auto-approval in a trusted directory when shellConfined is false", () => {
    const home = mkdtempSync(path.join(tmpdir(), "omega-trust-home-"));
    const ws = mkdtempSync(path.join(tmpdir(), "omega-trust-ws-"));
    dirs.push(home, ws);
    const env = { OMEGA_HOME: home } as NodeJS.ProcessEnv;
    recordDirectoryTrustDecision({ workspaceRoot: ws, decision: "trusted", sessionId: "test-session", env });

    const confinedGate = directoryTrustAutoApprovalGate({ workspaceRoot: ws, env, shellConfined: true });
    expect(confinedGate()).toBe(true);

    const unconfinedGate = directoryTrustAutoApprovalGate({ workspaceRoot: ws, env, shellConfined: false });
    expect(unconfinedGate()).toBe(false);
  });

  it("invokes redoRewindRestore from /redo when the edit redo stack is empty", async () => {
    const out: string[] = [];
    let called = 0;
    const cmds = createEditHistorySlashCommands({
      io: { stdout: { write: (s: string) => (out.push(s), true) } },
      json: false,
      sandbox: {
        writeFile: async () => undefined,
        deleteFile: async () => undefined
      },
      undoStack: [],
      redoStack: [],
      redoRewindRestore: async () => {
        called += 1;
        return { restored: true, summary: "palette.txt" };
      }
    });
    const redo = cmds.find((c) => c.name === "/redo")!;
    await redo.run("/redo", {} as never);
    expect(called).toBe(1);
    expect(out.join("")).toContain("palette.txt");
  });
});
