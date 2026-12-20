import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createInterface } from "node:readline/promises";
import path from "node:path";

import { LIFECYCLE_HOOK_EVENTS, type LifecycleHookEvent } from "./chat/lifecycle-hooks.js";

export const OMEGA_HOOKS_IMPORT_PROTOCOL = "omega-hooks-import/v1" as const;

export interface HooksCommandIo {
  readonly cwd?: string;
  readonly stdout?: (text: string) => void;
  readonly confirm?: (question: string) => Promise<boolean>;
  readonly isTty?: boolean;
}

interface ClaudeHookRule {
  readonly matcher?: unknown;
  readonly hooks?: unknown;
  readonly command?: unknown;
  readonly type?: unknown;
  readonly args?: unknown;
  readonly timeoutMs?: unknown;
  readonly timeout?: unknown;
}

interface ConvertedHook {
  readonly matcher?: unknown;
  readonly type: "command";
  readonly command: string | readonly string[];
  readonly args?: readonly string[];
  readonly timeoutMs?: number;
  readonly timeout?: number;
}

export interface ClaudeHooksImportPreview {
  readonly config: { readonly hooks: Partial<Record<LifecycleHookEvent, readonly ConvertedHook[]>> };
  readonly commands: readonly string[];
  readonly unsupported: readonly string[];
}

const SUPPORTED_EVENTS = new Set<string>(LIFECYCLE_HOOK_EVENTS);
const FLAGS = ["--yes", "--json"] as const;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function asRuleList(value: unknown): ClaudeHookRule[] {
  return Array.isArray(value) ? value.filter(isRecord) as ClaudeHookRule[] : [];
}

function commandDisplay(command: string | readonly string[], args?: readonly string[]): string {
  if (typeof command !== "string") return JSON.stringify(command);
  return args === undefined || args.length === 0 ? command : `${command} ${args.join(" ")}`;
}

function normalizeCommand(rule: ClaudeHookRule): ConvertedHook[] {
  const nested = asRuleList(rule.hooks);
  const sources = nested.length > 0 ? nested : [rule];
  const converted: ConvertedHook[] = [];
  for (const source of sources) {
    if (source.type !== undefined && source.type !== "command") continue;
    if (typeof source.command !== "string" && !Array.isArray(source.command)) continue;
    if (Array.isArray(source.command) && source.command.some((part) => typeof part !== "string")) continue;
    const args = Array.isArray(source.args) && source.args.every((part) => typeof part === "string")
      ? source.args as string[]
      : undefined;
    const command = Array.isArray(source.command) ? source.command as string[] : source.command as string;
    const timeoutMs = typeof source.timeoutMs === "number" ? source.timeoutMs : undefined;
    const timeout = typeof source.timeout === "number" ? source.timeout : undefined;
    converted.push({
      ...(rule.matcher !== undefined ? { matcher: rule.matcher } : {}),
      type: "command",
      command,
      ...(args !== undefined ? { args } : {}),
      ...(timeoutMs !== undefined ? { timeoutMs } : {}),
      ...(timeout !== undefined ? { timeout } : {})
    });
  }
  return converted;
}

/** Convert Claude Code's settings.json hook shape without executing or trusting any command. */
export function convertClaudeCodeHooks(raw: unknown): ClaudeHooksImportPreview {
  if (!isRecord(raw) || !isRecord(raw.hooks)) {
    return { config: { hooks: {} }, commands: [], unsupported: ["settings.json must contain a hooks object"] };
  }

  const hooks: Partial<Record<LifecycleHookEvent, ConvertedHook[]>> = {};
  const commands: string[] = [];
  const unsupported: string[] = [];
  for (const [event, value] of Object.entries(raw.hooks)) {
    if (!SUPPORTED_EVENTS.has(event)) {
      unsupported.push(`${event}: event is not supported by Omega`);
      continue;
    }
    const converted: ConvertedHook[] = [];
    for (const [index, rule] of asRuleList(value).entries()) {
      const rules = normalizeCommand(rule);
      if (rules.length === 0) {
        unsupported.push(`${event}[${index}]: no command hook found`);
        continue;
      }
      converted.push(...rules);
      for (const hook of rules) commands.push(`${event}${hook.matcher === undefined ? "" : ` matcher=${JSON.stringify(hook.matcher)}`}: ${commandDisplay(hook.command, hook.args)}`);
    }
    if (converted.length > 0) hooks[event as LifecycleHookEvent] = converted;
  }
  return { config: { hooks }, commands, unsupported };
}

function unknownFlags(args: readonly string[]): string[] {
  return args.filter((arg) => arg.startsWith("--") && !FLAGS.includes(arg as (typeof FLAGS)[number]));
}

function usage(): string {
  return [
    "omega hooks — import compatible lifecycle hooks",
    "",
    "  omega hooks import <.claude/settings.json> [--yes] [--json]",
    "",
    "The import always prints the exact commands it found before writing .omega/hooks.json.",
    "Imported commands still run behind Omega's workspace trust gate."
  ].join("\n");
}

async function confirmImport(io: HooksCommandIo, question: string): Promise<boolean> {
  if (io.confirm !== undefined) return io.confirm(question);
  if (io.isTty === false || !process.stdin.isTTY) return false;
  const readline = createInterface({ input: process.stdin, output: process.stdout });
  try {
    const answer = await readline.question(`${question} [y/N] `);
    return answer.trim().toLowerCase() === "y" || answer.trim().toLowerCase() === "yes";
  } finally {
    readline.close();
  }
}

async function importHooks(args: readonly string[], io: HooksCommandIo, out: (text: string) => void): Promise<number> {
  const unknown = unknownFlags(args);
  if (unknown.length > 0) {
    out(`Nothing was imported: unknown flag(s) ${unknown.join(", ")}. Supported: ${FLAGS.join(", ")}\n`);
    return 2;
  }
  const sourceArg = args.find((arg) => !arg.startsWith("--"));
  if (sourceArg === undefined) {
    out("Usage: omega hooks import <.claude/settings.json> [--yes] [--json]\n");
    return 2;
  }
  const cwd = path.resolve(io.cwd ?? process.cwd());
  const sourcePath = path.resolve(cwd, sourceArg);
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(sourcePath, "utf8")) as unknown;
  } catch (error) {
    out(`Nothing was imported: cannot read ${sourcePath}: ${error instanceof Error ? error.message : String(error)}\n`);
    return 1;
  }

  const preview = convertClaudeCodeHooks(raw);
  if (preview.commands.length === 0) {
    out(`Nothing was imported: no supported command hooks found in ${sourcePath}.\n`);
    for (const issue of preview.unsupported) out(`  - ${issue}\n`);
    return 1;
  }

  const targetPath = path.join(cwd, ".omega", "hooks.json");
  const result = {
    protocol: OMEGA_HOOKS_IMPORT_PROTOCOL,
    source: sourcePath,
    target: targetPath,
    commands: preview.commands,
    unsupported: preview.unsupported,
    imported: false
  };
  if (args.includes("--json")) {
    out(`${JSON.stringify(result)}\n`);
  } else {
    out(`Found ${preview.commands.length} command hook${preview.commands.length === 1 ? "" : "s"} in ${sourcePath}:\n`);
    for (const command of preview.commands) out(`  ${command}\n`);
    for (const issue of preview.unsupported) out(`  skipped: ${issue}\n`);
  }

  const replaceNote = existsSync(targetPath) ? ` and replace ${targetPath}` : ` and write ${targetPath}`;
  const approved = args.includes("--yes") || await confirmImport(io, `Trust these exact commands${replaceNote}?`);
  if (!approved) {
    out("Import cancelled; no commands were trusted and no files were changed.\n");
    return 1;
  }

  mkdirSync(path.dirname(targetPath), { recursive: true });
  writeFileSync(targetPath, `${JSON.stringify(preview.config, null, 2)}\n`, "utf8");
  if (args.includes("--json")) {
    out(`${JSON.stringify({ ...result, imported: true })}\n`);
  } else {
    out(`Imported ${preview.commands.length} command hook${preview.commands.length === 1 ? "" : "s"} into ${targetPath}.\n`);
  }
  return 0;
}

export async function hooksCommand(args: readonly string[], io: HooksCommandIo = {}): Promise<number> {
  const out = io.stdout ?? ((text: string) => process.stdout.write(text));
  const sub = args[0];
  if (sub === "--help" || sub === "-h" || sub === "help" || sub === undefined) {
    out(usage() + "\n");
    return 0;
  }
  if (sub === "import") return importHooks(args.slice(1), io, out);
  out(`Unknown subcommand '${sub}'.\n\n${usage()}\n`);
  return 2;
}
