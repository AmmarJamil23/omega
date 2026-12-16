#!/usr/bin/env node
// Kept in source so package managers can link this command before the first build.
import "./check-node.mjs";
import { statSync } from "node:fs";
import { fileURLToPath } from "node:url";

const entry = new URL("../dist/index.js", import.meta.url);
try {
  statSync(entry);
} catch (error) {
  if (error.code !== "ENOENT") throw error;
  console.error('Omega command is not built. Run "pnpm build" from the Omega workspace root, then retry.');
  process.exit(1);
}
// Default unset NODE_ENV to production before Ink/React load so react-reconciler does not
// accumulate development performance.measure timeline entries across long chat sessions.
if (!Object.hasOwn(process.env, "VITEST") && !Object.hasOwn(process.env, "NODE_TEST_CONTEXT") && (!Object.hasOwn(process.env, "NODE_ENV") || !process.env.NODE_ENV)) {
  process.env.NODE_ENV = "production";
}
// Keep the built entry's main-module guard, argv, signals and exit status intact.
process.argv[1] = fileURLToPath(entry);
await import("../dist/index.js");
