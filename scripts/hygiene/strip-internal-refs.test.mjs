import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  buildPathReferenceRewriter,
  isIdNamedPath,
  planPathRenames,
  runStripInternalRefs,
  stripTrackerIdsFromContent,
  stripTrackerIdsFromLine,
} from "./strip-internal-refs.mjs";

const OME = "OME" + "-";
const OME_LOWER = "ome";
const RL_LOWER = "rl";

test("stripTrackerIdsFromLine removes parenthetical, leading, inline and slash-paired ids cleanly", () => {
  assert.equal(
    stripTrackerIdsFromLine(`// ${OME}1234: keep the explanation`),
    "// keep the explanation",
  );
  assert.equal(
    stripTrackerIdsFromLine(`/** ${OME}74 — the receipt shape. */`),
    "/** the receipt shape. */",
  );
  assert.equal(
    stripTrackerIdsFromLine(`describe("${OME}1254 memory erase", () => {`),
    'describe("memory erase", () => {',
  );
  assert.equal(
    stripTrackerIdsFromLine(`it("preserves order (${OME}2014)", () => {`),
    'it("preserves order", () => {',
  );
  assert.equal(
    stripTrackerIdsFromLine(`  // ${OME}979/${OME}949 census sync: bounded cut.`),
    "  // census sync: bounded cut.",
  );
  assert.equal(stripTrackerIdsFromLine(`const x = 1; // ${OME}1341`), "const x = 1;");
  assert.equal(
    stripTrackerIdsFromLine(`  "reviewed": "2026-11-30 ${OME}1283 triage: test-only"`),
    '  "reviewed": "2026-11-30 triage: test-only"',
  );
  assert.equal(
    stripTrackerIdsFromLine(`// outside the gate files (recorded with ${OME}2610): safe`),
    "// outside the gate files: safe",
  );
  // Preserves line count and leaves non-matching lines untouched
  const clean = "const OMEGA_HOME = '/tmp/omega'; // OME-1 is too short";
  assert.equal(stripTrackerIdsFromLine(clean), clean);
});

test("stripTrackerIdsFromContent is idempotent and preserves exact line count", () => {
  const input = [
    `// ${OME}1234: header note`,
    `export const value = 42; // ${OME}99`,
    `// preserves (${OME}50, ${OME}74) context`,
    "",
  ].join("\n");
  const once = stripTrackerIdsFromContent(input);
  const twice = stripTrackerIdsFromContent(once);
  assert.equal(twice, once);
  assert.equal(once.split("\n").length, input.split("\n").length);
  assert.equal(new RegExp(`${OME}\\d{2,}`).test(once), false);
});

test("isIdNamedPath and planPathRenames detect tracker paths and resolve collisions deterministically", () => {
  const idPathA = `packages/cli/src/chat/orchestration-script-${OME_LOWER}1156-slash.test.ts`;
  const existingPath = "packages/cli/src/chat/orchestration-script-slash.test.ts";
  const rlPath = `packages/cli/src/dev/${RL_LOWER}2203-boot-identity.test.ts`;
  const dirPath = `packages/core/test-support/${OME_LOWER}82-adversary/cases.mjs`;

  assert.equal(isIdNamedPath(idPathA), true);
  assert.equal(isIdNamedPath(rlPath), true);
  assert.equal(isIdNamedPath(dirPath), true);
  assert.equal(isIdNamedPath("packages/core/src/omega-runtime.ts"), false);
  assert.equal(isIdNamedPath("packages/cli/src/url-parser.test.ts"), false);

  const renames = planPathRenames([existingPath, idPathA, rlPath, dirPath]);
  assert.equal(renames.get(idPathA), "packages/cli/src/chat/orchestration-script-slash-2.test.ts");
  assert.equal(renames.get(rlPath), "packages/cli/src/dev/boot-identity.test.ts");
  assert.equal(renames.get(dirPath), "packages/core/test-support/screen-adversary/cases.mjs");
  assert.equal(renames.has(existingPath), false);
});

test("buildPathReferenceRewriter updates ESM imports and full paths", () => {
  const oldFixture = `packages/cli/src/dev/${RL_LOWER}2203-export-confirmation-fixture.ts`;
  const newFixture = "packages/cli/src/dev/export-confirmation-fixture.ts";
  const rewriter = buildPathReferenceRewriter(new Map([[oldFixture, newFixture]]));
  const sample = [
    `import { confirm } from "./${RL_LOWER}2203-export-confirmation-fixture.js";`,
    `// see ${oldFixture}`,
  ].join("\n");
  assert.equal(
    rewriter(sample),
    ['import { confirm } from "./export-confirmation-fixture.js";', `// see ${newFixture}`].join(
      "\n",
    ),
  );
});

test("runStripInternalRefs --check fails before --write and passes after on a temporary git repo", () => {
  const repo = mkdtempSync(join(tmpdir(), "omega-strip-refs-"));
  try {
    const git = (args) => execFileSync("git", args, { cwd: repo, stdio: "pipe" });
    git(["init", "-q"]);
    git(["config", "user.name", "Test"]);
    git(["config", "user.email", "test@example.com"]);

    mkdirSync(join(repo, "src"), { recursive: true });
    const fixtureRel = `src/${RL_LOWER}2203-helper.ts`;
    const testRel = `src/${OME_LOWER}1234-feature.test.ts`;
    writeFileSync(join(repo, fixtureRel), `// ${OME}1234: helper\nexport const ok = true;\n`);
    writeFileSync(
      join(repo, testRel),
      `import { ok } from "./${RL_LOWER}2203-helper.js";\n// verified (${OME}1234)\nexport const check = ok;\n`,
    );
    git(["add", "."]);
    git(["commit", "-q", "-m", "initial"]);

    const before = runStripInternalRefs(repo, { write: false });
    assert.equal(before.clean, false);
    assert.equal(before.modifiedCount, 2);
    assert.equal(before.renamedCount, 2);

    const written = runStripInternalRefs(repo, { write: true });
    assert.equal(written.modifiedCount, 2);
    assert.equal(written.renamedCount, 2);

    assert.equal(existsSync(join(repo, "src/helper.ts")), true);
    assert.equal(existsSync(join(repo, "src/feature.test.ts")), true);
    assert.equal(existsSync(join(repo, fixtureRel)), false);
    assert.equal(existsSync(join(repo, testRel)), false);
    assert.equal(
      readFileSync(join(repo, "src/feature.test.ts"), "utf8"),
      'import { ok } from "./helper.js";\n// verified\nexport const check = ok;\n',
    );

    const after = runStripInternalRefs(repo, { write: false });
    assert.equal(after.clean, true);
    assert.equal(after.modifiedCount, 0);
    assert.equal(after.renamedCount, 0);
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});
