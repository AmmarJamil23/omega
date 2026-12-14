// install.sh --no-build and --force-build: both parse, both are in the usage text, and each picks the
// build path it names. The installer runs from a copy in a scratch root with stub `pnpm` and `corepack`
// on PATH, so nothing is installed or built: the stub logs its arguments and fails, which stops the
// installer at its first pnpm step and shows which step that was.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { REPO_ROOT } from "./coordinates.mjs";

const skip = process.platform === "win32" ? "install.sh is a bash script" : false;

function scratch(t, { built = false, nodeModules = false } = {}) {
  const dir = mkdtempSync(path.join(tmpdir(), "omega-install-flags-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const root = path.join(dir, "root");
  const bin = path.join(dir, "stub-bin");
  mkdirSync(root);
  mkdirSync(bin);
  copyFileSync(path.join(REPO_ROOT, "install.sh"), path.join(root, "install.sh"));
  if (built) {
    mkdirSync(path.join(root, "packages", "cli", "dist"), { recursive: true });
    writeFileSync(path.join(root, "packages", "cli", "dist", "index.js"), "");
  }
  if (nodeModules) mkdirSync(path.join(root, "node_modules"));
  const log = path.join(dir, "pnpm.log");
  writeFileSync(path.join(bin, "pnpm"), `#!/bin/sh\nprintf '%s\\n' "$*" >> "${log}"\nexit 3\n`);
  writeFileSync(path.join(bin, "corepack"), "#!/bin/sh\nexit 0\n");
  chmodSync(path.join(bin, "pnpm"), 0o755);
  chmodSync(path.join(bin, "corepack"), 0o755);
  const run = (...args) => {
    const ran = spawnSync("bash", [path.join(root, "install.sh"), ...args], {
      encoding: "utf8",
      env: {
        PATH: [bin, path.dirname(process.execPath), "/usr/bin", "/bin"].join(path.delimiter),
        HOME: path.join(dir, "home"),
        OMEGA_BIN_DIR: path.join(dir, "out-bin"),
        OMEGA_INSTALL_DIR: path.join(dir, "out-share", "omega")
      }
    });
    return { status: ran.status, stdout: ran.stdout, stderr: ran.stderr, pnpm: existsSync(log) ? readFileSync(log, "utf8").trim().split("\n") : [] };
  };
  return { run };
}

test("--help lists --no-build and --force-build, and both flags parse", { skip }, (t) => {
  const { run } = scratch(t);
  for (const flag of ["--no-build", "--force-build"]) {
    const ran = run(flag, "--help");
    assert.equal(ran.status, 0, ran.stderr);
    assert.match(ran.stdout, /--no-build +Reuse the existing workspace build/);
    assert.match(ran.stdout, /--force-build +Reinstall and rebuild/);
  }
  const unknown = run("--no-such-flag");
  assert.equal(unknown.status, 1);
  assert.match(unknown.stderr, /Usage: \.\/install\.sh .*\[--no-build \| --force-build\]/);
});

test("--no-build and --force-build together are refused before anything runs", { skip }, (t) => {
  const { run } = scratch(t, { built: true, nodeModules: true });
  const ran = run("--no-build", "--force-build");
  assert.equal(ran.status, 1);
  assert.match(ran.stderr, /--no-build and --force-build cannot be used together/);
  assert.deepEqual(ran.pnpm, []);
});

test("--no-build with no workspace build fails and names the missing file", { skip }, (t) => {
  const { run } = scratch(t);
  const ran = run("--no-build");
  assert.equal(ran.status, 1);
  assert.match(ran.stderr, /--no-build requires an existing build \(packages\/cli\/dist\/index\.js not found\)/);
  assert.deepEqual(ran.pnpm, []);
});

test("--no-build reuses the build: the first pnpm step is the bundle, not install", { skip }, (t) => {
  const { run } = scratch(t, { built: true });
  const ran = run("--no-build");
  assert.notEqual(ran.status, 0);
  assert.match(ran.stdout, /Reusing existing up-to-date workspace build/);
  assert.deepEqual(ran.pnpm, ["--filter @omega/cli bundle"]);
});

test("--force-build rebuilds an up-to-date workspace that would otherwise be reused", { skip }, (t) => {
  const { run } = scratch(t, { built: true, nodeModules: true });
  const reused = run();
  assert.match(reused.stdout, /Reusing existing up-to-date workspace build/);
  assert.deepEqual(reused.pnpm, ["--filter @omega/cli bundle"]);

  const { run: runForced } = scratch(t, { built: true, nodeModules: true });
  const forced = runForced("--force-build");
  assert.notEqual(forced.status, 0);
  assert.doesNotMatch(forced.stdout, /Reusing existing/);
  assert.deepEqual(forced.pnpm, ["install --frozen-lockfile"]);
});
