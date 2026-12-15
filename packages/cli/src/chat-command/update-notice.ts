import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { connectHomeDir } from "../connect/store.js";
import type { ChatCommandIo } from "../chat/types.js";
import { hasFlag } from "../chat/utils.js";

function userTelemetryEnabledForNotice(env: NodeJS.ProcessEnv): boolean {
  const file = path.join(connectHomeDir(env), "config.json");
  if (!existsSync(file)) return true;
  try {
    const parsed = JSON.parse(readFileSync(file, "utf8")) as { telemetry?: unknown; features?: { telemetry?: unknown } };
    if (typeof parsed.features?.telemetry === "boolean") return parsed.features.telemetry;
    if (typeof parsed.telemetry === "boolean") return parsed.telemetry;
  } catch { /* keep default */ }
  return true;
}

export async function maybeShowChatUpdateNotice(
  args: readonly string[],
  io: ChatCommandIo,
): Promise<void> {
  if (hasFlag(args, "--json") || io.stdout !== undefined) {
    return;
  }
  const env = io.env ?? process.env;
  if (!userTelemetryEnabledForNotice(env)) {
    return;
  }
  try {
    const { maybeShowUpdateNotice } = await import("../update/update-command.js");
    maybeShowUpdateNotice(io, io.workspace ?? process.cwd(), env);
  } catch {
    /* the update check must never block or break chat startup */
  }
}
