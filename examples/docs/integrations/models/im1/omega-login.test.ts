// The Anthropic page's `omega login` section: the CLI stores an API key in connect.json under the
// Omega home with mode 0600, `omega auth status` shows it without printing it, `omega login claude`
// without a terminal names the Anthropic Console page, and `omega login --reuse` is the Claude Code
// route: it asks Claude Code itself (`claude auth status --json`) whether it is signed in, reads no
// Claude credential and stores nothing. Run in a throwaway home with a PATH the test controls (so a
// real Claude Code on this machine is never found); the `claude` here is a stand-in script that only
// answers that status question, and nothing reaches a vendor.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

const CLI = join(import.meta.dirname, "../../../../../packages/cli/dist/index.js");

function omega(home: string, args: string[]) {
  const bin = join(home, "bin");
  mkdirSync(bin, { recursive: true });
  const run = spawnSync(process.execPath, [CLI, ...args], {
    env: { PATH: bin, HOME: home, OMEGA_HOME: join(home, ".omega"), OMEGA_OFFLINE: "1", NODE_NO_WARNINGS: "1" },
    encoding: "utf8",
    input: ""
  });
  return { code: run.status, out: `${run.stdout}${run.stderr}` };
}

test("omega login stores an Anthropic key in connect.json (mode 0600); auth status shows it masked", (t) => {
  const home = mkdtempSync(join(tmpdir(), "omega-docs-im1-login-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const login = omega(home, ["login", "anthropic", "--api-key", "--key", "placeholder-anthropic-key"]);
  assert.equal(login.code, 0, login.out);
  assert.match(login.out, /Stored anthropic API key/);
  const file = join(home, ".omega", "connect.json");
  assert.equal(statSync(file).mode & 0o777, 0o600);
  const status = omega(home, ["auth", "status"]);
  assert.match(status.out, /anthropic: apiKey \(manual\)/);
  assert.doesNotMatch(status.out, /placeholder-anthropic-key/, "the key is never printed");
});

test("omega login claude without a terminal names the Anthropic Console page and stores nothing", (t) => {
  const home = mkdtempSync(join(tmpdir(), "omega-docs-im1-login-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const login = omega(home, ["login", "claude"]);
  assert.equal(login.code, 1, login.out);
  assert.match(login.out, /https:\/\/platform\.claude\.com\/settings\/keys/);
  assert.equal(existsSync(join(home, ".omega", "connect.json")), false);
});

test("omega login --reuse reads no Claude credential: without Claude Code it says so, with it it names the route", (t) => {
  const home = mkdtempSync(join(tmpdir(), "omega-docs-im1-login-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const absent = omega(home, ["login", "--reuse"]);
  assert.equal(absent.code, 1, absent.out);
  assert.match(absent.out, /Claude Code \(`claude`\) was not found/);

  // A stand-in for Claude Code: it answers `claude auth status --json` in Claude Code's own shape
  // and nothing else (the test's PATH has no other programs, so it uses shell builtins only).
  const claude = join(home, "bin", "claude");
  const fakeClaude = (status: string) =>
    writeFileSync(
      claude,
      "#!/bin/sh\n" +
        'if [ "$1" = auth ] && [ "$2" = status ] && [ "$3" = --json ]; then\n' +
        `  echo '${status}'\n` +
        "  exit 0\n" +
        "fi\n" +
        "exit 2\n"
    );

  fakeClaude('{"loggedIn":false,"authMethod":"none"}');
  chmodSync(claude, 0o755);
  const signedOut = omega(home, ["login", "--reuse"]);
  assert.equal(signedOut.code, 1, signedOut.out);
  assert.match(signedOut.out, /not signed in yet/);
  assert.match(signedOut.out, /claude auth login --claudeai/);
  assert.equal(existsSync(join(home, ".omega", "connect.json")), false, "nothing is stored");

  fakeClaude('{"loggedIn":true,"authMethod":"claude.ai","subscriptionType":"max"}');
  const found = omega(home, ["login", "--reuse"]);
  assert.equal(found.code, 0, found.out);
  assert.match(found.out, /omega code-worker chat --provider claude-code/);
  assert.equal(existsSync(join(home, ".omega", "connect.json")), false, "nothing is stored");
});
