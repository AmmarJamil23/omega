// install.sh must warn when an earlier PATH entry (usually the npm package)
// still runs instead of the source install, and print how to use or switch.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync, chmodSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const installer = readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "install.sh"), "utf8");

function slice(startMarker, endMarker) {
  const start = installer.indexOf(startMarker);
  assert.ok(start >= 0, `missing ${startMarker}`);
  const end = installer.indexOf(endMarker, start);
  assert.ok(end > start, `missing ${endMarker}`);
  return installer.slice(start, end);
}

const shadowBlock = slice("hash -r 2>/dev/null || true", "\necho\nok \"Done. Next:\"");

function fakeOmega(file) {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, "#!/bin/sh\necho omega\n");
  chmodSync(file, 0o755);
}

function run(pathDirs, targetDir) {
  const script = `set -eu\nTARGET_DIR=${JSON.stringify(targetDir)}\n${shadowBlock}\n`;
  return execFileSync("/bin/sh", ["-c", script], {
    env: { PATH: [...pathDirs, "/usr/bin", "/bin"].join(":") },
    encoding: "utf8"
  });
}

test("warns with PATH ordering, npm switch steps, and direct binary path when an earlier PATH entry shadows the install", () => {
  const root = mkdtempSync(path.join(tmpdir(), "omega-shadow-"));
  try {
    const npmBin = path.join(root, ".npm-global", "bin");
    fakeOmega(path.join(root, ".npm-global", "lib", "node_modules", "@future-agi", "omega", "dist", "bin.js"));
    mkdirSync(npmBin, { recursive: true });
    symlinkSync(path.join(root, ".npm-global", "lib", "node_modules", "@future-agi", "omega", "dist", "bin.js"), path.join(npmBin, "omega"));
    const localBin = path.join(root, ".local", "bin");
    fakeOmega(path.join(localBin, "omega"));

    const out = run([npmBin, localBin], localBin);
    assert.match(out, /another omega earlier on PATH/);
    assert.ok(out.includes(path.join(npmBin, "omega")));
    assert.ok(out.includes(`Put ${localBin} first on PATH`));
    assert.match(out, /npm uninstall -g @future-agi\/omega/);
    assert.ok(out.includes(`Until then, run this install as: ${path.join(localBin, "omega")}`));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("stays quiet when the new install is the omega that runs", () => {
  const root = mkdtempSync(path.join(tmpdir(), "omega-shadow-"));
  try {
    const localBin = path.join(root, ".local", "bin");
    fakeOmega(path.join(localBin, "omega"));
    assert.equal(run([localBin], localBin), "");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("the refusal for an npm-owned command link resolves symlinks and says how to switch", () => {
  assert.match(
    installer,
    /readlink -f -- "\$\{COMMAND_LINK\}"[\s\S]*\*node_modules\/@future-agi\/omega\*\|\*npm\*\)[\s\S]*Refusing to overwrite npm-managed omega[\s\S]*npm uninstall -g @future-agi\/omega[\s\S]*OMEGA_BIN_DIR/
  );
});
