import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { chatWorktreeArg, prepareChatWorktree, validChatWorktreeName, withoutWorktreeAndWorkspaceArgs } from "./chat-worktree.js";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function repo(): string {
  const root = realpathSync(mkdtempSync(path.join(os.tmpdir(), "omega-chat-worktree-")));
  roots.push(root);
  const git = (...args: string[]) => execFileSync("git", args, { cwd: root, stdio: "pipe" });
  git("init", "-q");
  git("config", "user.email", "fixture@example.invalid");
  git("config", "user.name", "Fixture");
  writeFileSync(path.join(root, "README.md"), "hello\n");
  git("add", "README.md");
  git("commit", "-q", "-m", "init");
  return root;
}

describe("omega chat --worktree", () => {
  it("makes the named worktree on first use and reopens it after", async () => {
    const root = repo();
    const first = await prepareChatWorktree({ workspaceRoot: root, name: "fix-login" });
    expect(first).toMatchObject({ ok: true, created: true, branch: "omega/worktree/fix-login", path: path.join(root, ".omega", "worktrees", "fix-login") });
    expect(existsSync(path.join(root, ".omega", "worktrees", "fix-login", "README.md"))).toBe(true);
    const again = await prepareChatWorktree({ workspaceRoot: root, name: "fix-login" });
    expect(again).toMatchObject({ ok: true, created: false, branch: "omega/worktree/fix-login" });
    // From inside the worktree the same name resolves to the same checkout.
    const inside = await prepareChatWorktree({ workspaceRoot: path.join(root, ".omega", "worktrees", "fix-login"), name: "fix-login" });
    expect(inside).toMatchObject({ ok: true, created: false, path: path.join(root, ".omega", "worktrees", "fix-login") });
  });

  it("refuses a bad name and a folder outside git", async () => {
    expect(validChatWorktreeName("ok_name-1.2")).toBe(true);
    for (const bad of ["", "../x", ".hidden", "a/b", "x.lock"]) expect(validChatWorktreeName(bad)).toBe(false);
    const root = repo();
    expect(await prepareChatWorktree({ workspaceRoot: root, name: "../escape" })).toMatchObject({ ok: false });
    const plain = mkdtempSync(path.join(os.tmpdir(), "omega-chat-worktree-plain-"));
    roots.push(plain);
    expect(await prepareChatWorktree({ workspaceRoot: plain, name: "x" })).toMatchObject({ ok: false, reason: expect.stringContaining("not inside a git repository") });
  });

  it("reads the flag and swaps it for --workspace", () => {
    expect(chatWorktreeArg(["--model", "m", "--worktree", "w1"])).toEqual({ present: true, value: "w1" });
    expect(chatWorktreeArg(["--worktree=w2"])).toEqual({ present: true, value: "w2" });
    expect(chatWorktreeArg(["--worktree"])).toEqual({ present: true });
    expect(chatWorktreeArg(["--model", "m"])).toEqual({ present: false });
    expect(withoutWorktreeAndWorkspaceArgs(["--worktree", "w", "--workspace", "/a", "--model", "m", "--workspace=/b"])).toEqual(["--model", "m"]);
  });
});
