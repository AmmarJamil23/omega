import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import {
  LIFECYCLE_HOOK_EVENTS,
  runWorkspaceLifecycleHooks,
  type LifecycleHookEvent
} from "./chat/lifecycle-hooks.js";

export interface HooksCommandIo {
  readonly workspace?: string;
  readonly env?: NodeJS.ProcessEnv;
  readonly stdout?: Pick<NodeJS.WriteStream, "write">;
  readonly stderr?: Pick<NodeJS.WriteStream, "write">;
}

const HELP = [
  "omega hooks <add|test>",
  "",
  "omega hooks add <event> --command <command> [--matcher <pattern>] [--name <name>] [--timeout-ms <ms>] [--json]",
  "  Add a command hook to .omega/hooks.json.",
  "",
  "omega hooks test <event> [--tool <name>] [--reason <text>] [--json]",
  "  Run matching hooks with a sample payload and print the decision and latency.",
  "",
  `Events: ${LIFECYCLE_HOOK_EVENTS.join(", ")}`
].join("\n");

function valueAfter(args: readonly string[], flag: string): string | undefined {
  const index = args.indexOf(flag);
  return index >= 0 && index + 1 < args.length ? args[index + 1] : undefined;
}

function hasFlag(args: readonly string[], flag: string): boolean {
  return args.includes(flag);
}

function eventFrom(value: string | undefined): LifecycleHookEvent | undefined {
  return value !== undefined && (LIFECYCLE_HOOK_EVENTS as readonly string[]).includes(value)
    ? value as LifecycleHookEvent
    : undefined;
}

function usageError(err: Pick<NodeJS.WriteStream, "write">, message: string): number {
  err.write(`hooks: ${message}\n\n${HELP}\n`);
  return 2;
}

async function readConfig(configPath: string): Promise<Record<string, unknown>> {
  try {
    const raw = await readFile(configPath, "utf8");
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      throw new Error(".omega/hooks.json must contain a JSON object");
    }
    return parsed as Record<string, unknown>;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return { hooks: {} };
    }
    throw error;
  }
}

function addHook(config: Record<string, unknown>, event: LifecycleHookEvent, hook: Record<string, unknown>): void {
  const current = config.hooks;
  if (current === undefined) {
    const existing = config[event];
    config[event] = Array.isArray(existing) ? [...existing, hook] : [hook];
    return;
  }
  if (Array.isArray(current)) {
    current.push({ event, ...hook });
    return;
  }
  if (typeof current !== "object" || current === null) {
    throw new Error(".omega/hooks.json hooks must be an object or array");
  }
  const byEvent = current as Record<string, unknown>;
  const existing = byEvent[event];
  byEvent[event] = Array.isArray(existing) ? [...existing, hook] : [hook];
}

async function addCommand(args: readonly string[], io: Required<Pick<HooksCommandIo, "workspace" | "stdout" | "stderr">>): Promise<number> {
  const event = eventFrom(args[0]);
  if (event === undefined) return usageError(io.stderr, `event must be one of ${LIFECYCLE_HOOK_EVENTS.join(", ")}`);
  const command = valueAfter(args, "--command");
  if (command === undefined || command.trim().length === 0 || command.startsWith("-")) {
    return usageError(io.stderr, "--command is required");
  }
  const timeoutText = valueAfter(args, "--timeout-ms");
  const timeoutMs = timeoutText === undefined ? undefined : Number(timeoutText);
  if (timeoutText !== undefined && (!Number.isFinite(timeoutMs) || timeoutMs <= 0 || timeoutMs > 30_000)) {
    return usageError(io.stderr, "--timeout-ms must be between 1 and 30000");
  }
  const configPath = path.join(io.workspace, ".omega", "hooks.json");
  try {
    const config = await readConfig(configPath);
    const hook = {
      ...(valueAfter(args, "--name") !== undefined ? { name: valueAfter(args, "--name") } : {}),
      ...(valueAfter(args, "--matcher") !== undefined ? { matcher: valueAfter(args, "--matcher") } : {}),
      command,
      ...(timeoutMs !== undefined ? { timeoutMs } : {})
    };
    addHook(config, event, hook);
    await mkdir(path.dirname(configPath), { recursive: true });
    await writeFile(configPath, `${JSON.stringify(config, null, 2)}\n`, "utf8");
    const result = { ok: true, event, configPath, hook };
    if (hasFlag(args, "--json")) io.stdout.write(`${JSON.stringify(result)}\n`);
    else io.stdout.write(`Added ${event} hook${hook.name === undefined ? "" : ` '${hook.name}'`} to ${configPath}\n`);
    return 0;
  } catch (error) {
    io.stderr.write(`hooks add: ${error instanceof Error ? error.message : String(error)}\n`);
    return 1;
  }
}

async function testCommand(args: readonly string[], io: Required<Pick<HooksCommandIo, "workspace" | "stdout" | "stderr">>): Promise<number> {
  const event = eventFrom(args[0]);
  if (event === undefined) return usageError(io.stderr, `event must be one of ${LIFECYCLE_HOOK_EVENTS.join(", ")}`);
  const result = await runWorkspaceLifecycleHooks({
    workspaceRoot: io.workspace,
    env: io.env,
    trusted: true,
    event,
    ...(valueAfter(args, "--tool") !== undefined ? { toolName: valueAfter(args, "--tool") } : {}),
    ...(valueAfter(args, "--reason") !== undefined ? { reason: valueAfter(args, "--reason") } : {}),
    message: "omega hooks test"
  });
  const output = {
    ok: result.skipped === undefined && result.audit.errors === undefined,
    event,
    trusted: result.trusted,
    ...(result.skipped !== undefined ? { skipped: result.skipped } : {}),
    blocked: result.blocked,
    decision: result.blocked ? "block" : "allow",
    outcomes: result.outcomes,
    audit: result.audit
  };
  if (hasFlag(args, "--json")) io.stdout.write(`${JSON.stringify(output)}\n`);
  else {
    const last = result.outcomes[result.outcomes.length - 1];
    io.stdout.write(`Hook test ${event}: ${output.decision}${last === undefined ? "" : ` · ${last.elapsedMs}ms`}${result.skipped === undefined ? "" : ` · skipped: ${result.skipped}`}\n`);
  }
  return output.ok ? 0 : 1;
}

export async function hooksCommand(args: readonly string[], io: HooksCommandIo = {}): Promise<number> {
  const out = io.stdout ?? process.stdout;
  const err = io.stderr ?? process.stderr;
  const workspace = io.workspace ?? process.cwd();
  const common = { workspace, stdout: out, stderr: err } as const;
  const sub = args[0] ?? "help";
  if (sub === "help" || sub === "--help" || sub === "-h") {
    out.write(`${HELP}\n`);
    return 0;
  }
  if (sub === "add") return await addCommand(args.slice(1), common);
  if (sub === "test") return await testCommand(args.slice(1), { ...common, env: io.env ?? process.env });
  return usageError(err, `unknown subcommand '${sub}'`);
}
