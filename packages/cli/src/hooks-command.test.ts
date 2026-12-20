import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { hooksCommand } from "./hooks-command.js";
import { recordDirectoryTrustDecision } from "./chat/directory-trust.js";

function capture() {
  let out = "";
  let err = "";
  return {
    io: {
      stdout: { write: (value: string) => { out += value; return true; } },
      stderr: { write: (value: string) => { err += value; return true; } }
    },
    out: () => out,
    err: () => err
  };
}

const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe("omega hooks CLI", () => {
  it("adds a named hook and tests its block decision with latency", async () => {
    const workspace = await mkdtemp(path.join(tmpdir(), "omega-hooks-cli-"));
    dirs.push(workspace);
    const added = capture();
    const addCode = await hooksCommand([
      "add", "PreToolUse", "--name", "guard-danger", "--matcher", "danger_*",
      "--command", `printf '%s' '{\"decision\":\"block\",\"reason\":\"guarded\"}'`, "--json"
    ], { ...added.io, workspace });
    expect(addCode).toBe(0);
    expect(JSON.parse(added.out())).toMatchObject({ ok: true, hook: { name: "guard-danger", matcher: "danger_*" } });
    expect(await readFile(path.join(workspace, ".omega", "hooks.json"), "utf8")).toContain("guard-danger");
    const env = { PATH: process.env.PATH ?? "", HOME: process.env.HOME ?? workspace, OMEGA_HOME: path.join(workspace, ".omega-home") };
    recordDirectoryTrustDecision({ workspaceRoot: workspace, decision: "trusted", sessionId: "hooks-command-test", env });

    const tested = capture();
    const testCode = await hooksCommand(["test", "PreToolUse", "--tool", "danger_rm", "--json"], {
      ...tested.io,
      workspace,
      env
    });
    expect(testCode).toBe(0);
    const result = JSON.parse(tested.out()) as {
      blocked: boolean;
      decision: string;
      audit: { lastOutcome?: { outcome: string; elapsedMs: number; matcher?: string } };
    };
    expect(result).toMatchObject({ blocked: true, decision: "block", audit: { lastOutcome: { outcome: "blocked", matcher: "danger_*" } } });
    expect(result.audit.lastOutcome?.elapsedMs).toEqual(expect.any(Number));
  });
});
