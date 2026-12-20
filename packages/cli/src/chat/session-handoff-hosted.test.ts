import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { Sandbox, SandboxCommandResult, SandboxRunCommand } from "@omega/core";
import { afterEach, describe, expect, it } from "vitest";
import { createHostedSessionHandoffFire } from "./session-handoff-hosted.js";
import type { SessionHandoffRecord } from "./session-handoff.js";

const SHA = "117de3b62ed28db979b242e92c4b3fd61e8a3e26";
const roots: string[] = [];

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function record(overrides: Partial<SessionHandoffRecord> = {}): SessionHandoffRecord {
  return {
    id: "handoff-1",
    sessionId: "session-1",
    projectId: "project-1",
    instruction: "fix the parser",
    target: "hosted",
    artifactOnly: true,
    createdAt: "2026-12-20T00:00:00.000Z",
    turns: 1,
    transcriptDigest: "user: fix the parser",
    repositoryUrl: "https://github.com/future-agi/omega.git",
    commitSha: SHA,
    prevHash: "genesis",
    hash: "hash",
    status: "pending",
    ...overrides,
  };
}

function result(stdout = "", exitCode = 0): SandboxCommandResult {
  return { stdout, stderr: "", exitCode, timedOut: false };
}

class FakeSandbox implements Sandbox {
  readonly mode = "remote" as const;
  readonly commands: SandboxRunCommand[] = [];
  disposed = false;

  async run(command: SandboxRunCommand): Promise<SandboxCommandResult> {
    this.commands.push(command);
    if (command.command === "git" && command.args?.[0] === "rev-parse") return result(`${SHA}\n`);
    if (
      command.command === "git" &&
      command.args?.[0] === "diff" &&
      command.args?.[1] === "--name-only"
    )
      return result("src/parser.ts\nsrc/parser.test.ts\n");
    if (command.command === "git" && command.args?.[0] === "diff")
      return result("diff --git a/src/parser.ts b/src/parser.ts\n+fixed\n");
    if (command.command === "omega")
      return result('{"run":{"id":"run-42","status":"completed"}}\n');
    return result();
  }

  async readFile(): Promise<string> {
    return "";
  }
  async writeFile(): Promise<void> {
    return undefined;
  }
  async listFiles(): Promise<string[]> {
    return [];
  }
  async dispose(): Promise<void> {
    this.disposed = true;
  }
}

describe("hosted session handoff runner", () => {
  it("checks out the sealed SHA, runs headless Omega, pulls a patch, and disposes the sandbox", async () => {
    const workspaceRoot = mkdtempSync(path.join(tmpdir(), "omega-hosted-handoff-"));
    roots.push(workspaceRoot);
    const sandbox = new FakeSandbox();
    const fire = createHostedSessionHandoffFire({
      workspaceRoot,
      sandboxFactory: async () => sandbox,
    });

    const outcome = await fire(record());

    expect(outcome).toMatchObject({ status: "completed", runId: "run-42" });
    expect(outcome.artifact).toMatchObject({
      runId: "run-42",
      baseSha: SHA,
      headSha: SHA,
      changedFiles: 2,
      patchPath: ".omega/handoff-artifacts/handoff-1.patch",
    });
    expect(
      readFileSync(path.join(workspaceRoot, ".omega/handoff-artifacts/handoff-1.patch"), "utf8"),
    ).toContain("+fixed");
    expect(sandbox.disposed).toBe(true);
    expect(sandbox.commands).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ command: "git", args: ["fetch", "--depth=1", "origin", SHA] }),
        expect.objectContaining({ command: "git", args: ["checkout", "--detach", SHA] }),
        expect.objectContaining({
          command: "omega",
          args: expect.arrayContaining(["run", "--input", "fix the parser", "--durable", "--json"]),
        }),
      ]),
    );
  });

  it("fails closed before creating a sandbox when checkout metadata is absent", async () => {
    const workspaceRoot = mkdtempSync(path.join(tmpdir(), "omega-hosted-handoff-"));
    roots.push(workspaceRoot);
    let created = false;
    const fire = createHostedSessionHandoffFire({
      workspaceRoot,
      sandboxFactory: async () => {
        created = true;
        return new FakeSandbox();
      },
    });

    const missingMetadata = record();
    delete (missingMetadata as { repositoryUrl?: string }).repositoryUrl;
    delete (missingMetadata as { commitSha?: string }).commitSha;
    await expect(fire(missingMetadata)).rejects.toThrow("missing the sealed repository URL");
    expect(created).toBe(false);
    expect(existsSync(path.join(workspaceRoot, ".omega"))).toBe(false);
  });

  it("closes the sandbox when the headless run fails", async () => {
    const workspaceRoot = mkdtempSync(path.join(tmpdir(), "omega-hosted-handoff-"));
    roots.push(workspaceRoot);
    const sandbox = new FakeSandbox();
    const original = sandbox.run.bind(sandbox);
    sandbox.run = async (command) =>
      command.command === "omega" ? result("", 1) : original(command);
    const fire = createHostedSessionHandoffFire({
      workspaceRoot,
      sandboxFactory: async () => sandbox,
    });

    await expect(fire(record())).rejects.toThrow("omega run failed");
    expect(sandbox.disposed).toBe(true);
  });
});
