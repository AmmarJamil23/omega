#!/usr/bin/env node
// Runs every RSI demo test suite without stopping at the first failure, then prints a summary
// and exits 1 if any suite failed.
import { spawnSync } from "node:child_process";

const DEMO_SCRIPTS = [
  "test:demo-rsi-a",
  "test:demo-rsi-b",
  "test:demo-rsi-d",
  "test:demo-rsi-e",
  "test:demo-rsi-f"
];

const results = [];
for (const script of DEMO_SCRIPTS) {
  process.stdout.write(`\n=== ${script} ===\n`);
  const run = spawnSync("pnpm", ["run", script], { stdio: "inherit" });
  const ok = run.status === 0;
  results.push({ script, ok, status: run.status ?? 1 });
}

process.stdout.write("\n=== Demo test summary ===\n");
for (const r of results) {
  process.stdout.write(`  ${r.ok ? "PASS" : "FAIL"}  ${r.script} (exit ${r.status})\n`);
}
const failed = results.filter((r) => !r.ok);
if (failed.length > 0) {
  process.stderr.write(`\n${failed.length}/${results.length} demo test suite(s) failed.\n`);
  process.exit(1);
}
process.stdout.write(`\nAll ${results.length} demo test suites passed.\n`);
