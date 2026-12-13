/**
 * Small helpers the cookbooks share: Node plumbing that is not part of Omega, plus one re-export.
 *
 *   isMain(import.meta.url)       true when this module is the script node was asked to run
 *   tempDir(prefix)               a fresh directory under the OS temp dir, removed when the process exits
 *   startFakeOpenAIServer(opts)   a scripted OpenAI-compatible server on 127.0.0.1, from @omega/core/testing
 *   appendJsonLine / readJsonLines   write and read JSONL logs
 */

import { appendFileSync, existsSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
export { startFakeOpenAIServer } from "@omega/core/testing";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * True when the module at `importMetaUrl` is the entry script (`node path/to/index.mjs`), false when
 * it was imported, for example by its test. Lets one file be both a runnable recipe and a library.
 */
let friendlyErrorInstalled = false;

/** True when `error` is a call-budget overrun or missing-key refusal that should print as one line. */
function isFriendlyRecipeError(error) {
  const message = error instanceof Error ? error.message : String(error ?? "");
  return /^Live call budget:|^No API key\b|^Missing API key\b|\bis not set\b|Set [A-Z0-9_]+(?:_API_KEY|_TOKEN|_CREDS)\b/.test(message);
}

/** Format a recipe error as a single readable line (no stack trace). */
function formatRecipeError(error) {
  const message = error instanceof Error ? error.message : String(error ?? "");
  return message.split(/\r?\n/, 1)[0] || "Recipe failed.";
}

function installFriendlyMainErrorHandler() {
  if (friendlyErrorInstalled) return;
  friendlyErrorInstalled = true;
  const handle = (reason) => {
    if (isFriendlyRecipeError(reason) && process.env.OMEGA_DEBUG !== "1") {
      process.stderr.write(`${formatRecipeError(reason)}\n`);
      process.exit(1);
    }
    process.stderr.write(`${reason instanceof Error && reason.stack ? reason.stack : String(reason)}\n`);
    process.exit(1);
  };
  process.on("unhandledRejection", handle);
  process.on("uncaughtException", handle);
}

export function isMain(importMetaUrl) {
  const entry = process.argv[1];
  if (!entry) return false;
  try {
    const main = realpathSync(fileURLToPath(importMetaUrl)) === realpathSync(resolve(entry));
    if (main) installFriendlyMainErrorHandler();
    return main;
  } catch {
    return false;
  }
}

const tempDirs = new Set();
let cleanupRegistered = false;

/** Create a temporary directory that is deleted (recursively) when the process exits. */
export function tempDir(prefix = "omega-cookbook-") {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.add(dir);
  if (!cleanupRegistered) {
    cleanupRegistered = true;
    process.on("exit", () => {
      for (const path of tempDirs) rmSync(path, { recursive: true, force: true });
    });
  }
  return dir;
}

/** Append one JSON record as a line to `file` (JSONL). */
export function appendJsonLine(file, record) {
  appendFileSync(file, `${JSON.stringify(record)}\n`);
}

/** Read a JSONL file into an array of records. A missing file reads as []. */
export function readJsonLines(file) {
  if (!existsSync(file)) return [];
  return readFileSync(file, "utf8")
    .split("\n")
    .filter((line) => line.trim() !== "")
    .map((line) => JSON.parse(line));
}
