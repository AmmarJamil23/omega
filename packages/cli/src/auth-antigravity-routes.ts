import { execFile, spawn } from "node:child_process";
import { accessSync, constants, statSync } from "node:fs";
import path from "node:path";
import os from "node:os";

/** The local executable that owns Google Antigravity subscription authentication. */
export const ANTIGRAVITY_COMMAND = "agy";
export const ANTIGRAVITY_INSTALL_URL = "https://antigravity.google/cli";
export const ANTIGRAVITY_BACKEND = "antigravity" as const;
export const ANTIGRAVITY_DEFAULT_MODEL = "gemini-3.8-flash";

export type AntigravityBinaryLookup =
  { readonly ok: true; readonly path: string } | { readonly ok: false; readonly reason: string };

export interface AntigravityAuthStatus {
  readonly installed: boolean;
  readonly binaryPath?: string;
  readonly loggedIn: boolean;
  readonly models: readonly string[];
  readonly reason?: string;
}

export interface AntigravityCommandResult {
  readonly exitCode: number | null;
  readonly stdout: string;
  readonly stderr: string;
  readonly timedOut?: boolean;
}

export type AntigravityExecFn = (
  binary: string,
  args: readonly string[],
  options: { readonly env: NodeJS.ProcessEnv; readonly timeoutMs: number },
) => Promise<AntigravityCommandResult>;

export interface AntigravityAuthRouteContext {
  readonly out: (text: string) => void;
  readonly err: (text: string) => void;
  readonly env: NodeJS.ProcessEnv;
  readonly isTty?: boolean;
  readonly locateAntigravity?: () => AntigravityBinaryLookup;
  readonly probeAntigravityAuth?: () => Promise<AntigravityAuthStatus>;
  readonly runAntigravityLogin?: () => Promise<{
    readonly ok: boolean;
    readonly status: AntigravityAuthStatus;
    readonly reason?: string;
  }>;
}

const AUTH_PROBE_TIMEOUT_MS = 15_000;
const LOGIN_TIMEOUT_MS = 5 * 60_000;
const MODEL_LINE_RE = /^[A-Za-z0-9][A-Za-z0-9._:@/-]{0,127}$/u;

function executable(file: string): boolean {
  try {
    return (
      statSync(file).isFile() &&
      (process.platform === "win32" || (accessSync(file, constants.X_OK), true))
    );
  } catch {
    return false;
  }
}

/** Locate agy without reading any Antigravity credential material. */
export function findAntigravityBinary(
  env: NodeJS.ProcessEnv = process.env,
): AntigravityBinaryLookup {
  const explicit =
    env["ANTIGRAVITY_COMMAND"]?.trim() ||
    env["AGY_CLI_PATH"]?.trim() ||
    env["ANTIGRAVITY_CLI_PATH"]?.trim();
  if (explicit !== undefined && explicit.length > 0) {
    const resolved = path.resolve(explicit);
    return executable(resolved)
      ? { ok: true, path: resolved }
      : {
          ok: false,
          reason: `Google Antigravity CLI (agy) was not found at ${resolved}. Install it from ${ANTIGRAVITY_INSTALL_URL}.`,
        };
  }
  const separator = process.platform === "win32" ? ";" : ":";
  const name = process.platform === "win32" ? "agy.exe" : ANTIGRAVITY_COMMAND;
  for (const directory of (env.PATH ?? "").split(separator)) {
    if (directory.trim().length === 0) continue;
    const candidate = path.join(directory, name);
    if (executable(candidate)) return { ok: true, path: candidate };
  }
  const home = env.HOME?.trim() || os.homedir();
  const candidates = [
    path.join(home, ".gemini", "antigravity-cli", "bin", name),
    path.join(home, ".local", "bin", name),
    path.join("/usr/local/bin", name),
    path.join("/usr/bin", name),
  ];
  for (const candidate of candidates) {
    if (executable(candidate)) return { ok: true, path: candidate };
  }
  return {
    ok: false,
    reason: `Google Antigravity CLI (agy) was not found on PATH. Install it from ${ANTIGRAVITY_INSTALL_URL}.`,
  };
}

export function parseAntigravityModelsOutput(stdout: string): readonly string[] {
  const models: string[] = [];
  for (const raw of stdout.split(/\r?\n/u)) {
    const line = raw.trim();
    if (line.length === 0 || /fetching|loading|model(?:s)? available/iu.test(line)) continue;
    const candidate = line.split(/\s+/u)[0] ?? "";
    if (MODEL_LINE_RE.test(candidate) && !models.includes(candidate)) models.push(candidate);
  }
  return models;
}

function defaultExec(
  binary: string,
  args: readonly string[],
  options: { readonly env: NodeJS.ProcessEnv; readonly timeoutMs: number },
): Promise<AntigravityCommandResult> {
  return new Promise((resolve) => {
    execFile(
      binary,
      [...args],
      { env: options.env, timeout: options.timeoutMs, maxBuffer: 512 * 1024, windowsHide: true },
      (error, stdout, stderr) => {
        const detail = error as
          | (NodeJS.ErrnoException & { readonly code?: string | number; readonly killed?: boolean })
          | null;
        resolve({
          exitCode:
            detail?.code && typeof detail.code === "number"
              ? detail.code
              : error === null
                ? 0
                : null,
          stdout: String(stdout ?? ""),
          stderr: String(stderr ?? ""),
          ...(detail?.killed === true ? { timedOut: true } : {}),
        });
      },
    );
  });
}

/** Probe the official CLI with `agy models`; the OAuth token is never read by Omega. */
export async function probeAntigravityAuthStatus(
  options: {
    readonly env?: NodeJS.ProcessEnv;
    readonly explicitPath?: string;
    readonly timeoutMs?: number;
    readonly execCommand?: AntigravityExecFn;
  } = {},
): Promise<AntigravityAuthStatus> {
  const found =
    options.explicitPath !== undefined
      ? executable(options.explicitPath)
        ? { ok: true as const, path: path.resolve(options.explicitPath) }
        : { ok: false as const, reason: `agy is not executable at ${options.explicitPath}.` }
      : findAntigravityBinary(options.env ?? process.env);
  if (!found.ok) return { installed: false, loggedIn: false, models: [], reason: found.reason };
  const result = await (options.execCommand ?? defaultExec)(found.path, ["models"], {
    env: options.env ?? process.env,
    timeoutMs: options.timeoutMs ?? AUTH_PROBE_TIMEOUT_MS,
  });
  const models = parseAntigravityModelsOutput(result.stdout);
  if (result.exitCode === 0 && models.length > 0) {
    return { installed: true, binaryPath: found.path, loggedIn: true, models };
  }
  const detail =
    result.timedOut === true
      ? "agy models timed out"
      : ((result.stderr || result.stdout).trim().split(/\r?\n/u).filter(Boolean).at(-1) ??
        `agy models exited ${result.exitCode ?? "with an error"}`);
  return { installed: true, binaryPath: found.path, loggedIn: false, models: [], reason: detail };
}

export async function runAntigravityAuthLogin(
  options: {
    readonly env?: NodeJS.ProcessEnv;
    readonly explicitPath?: string;
    readonly isTty?: boolean;
    readonly spawnLogin?: (
      binary: string,
      args: readonly string[],
      options: { readonly env: NodeJS.ProcessEnv },
    ) => Promise<{ readonly exitCode: number | null; readonly error?: string }>;
  } = {},
): Promise<{
  readonly ok: boolean;
  readonly status: AntigravityAuthStatus;
  readonly reason?: string;
}> {
  const env = options.env ?? process.env;
  const initial = await probeAntigravityAuthStatus({
    env,
    ...(options.explicitPath !== undefined ? { explicitPath: options.explicitPath } : {}),
  });
  if (!initial.installed || initial.binaryPath === undefined)
    return {
      ok: false,
      status: initial,
      ...(initial.reason !== undefined ? { reason: initial.reason } : {}),
    };
  if (initial.loggedIn) return { ok: true, status: initial };
  if (options.isTty !== true && options.spawnLogin === undefined) {
    return {
      ok: false,
      status: initial,
      reason: `agy is not signed in${initial.reason ? ` (${initial.reason})` : ""}; run \\"agy\\" in an interactive terminal to sign in.`,
    };
  }
  const run =
    options.spawnLogin ??
    ((binary: string, args: readonly string[], spawnOptions: { readonly env: NodeJS.ProcessEnv }) =>
      new Promise<{ readonly exitCode: number | null; readonly error?: string }>((resolve) => {
        const child = spawn(binary, [...args], {
          env: spawnOptions.env,
          stdio: "inherit",
          windowsHide: true,
        });
        child.once("error", (error) => resolve({ exitCode: null, error: error.message }));
        child.once("exit", (exitCode) => resolve({ exitCode }));
      }));
  const result = await run(
    initial.binaryPath,
    ["-p", "Reply with exactly: OK", "--print-timeout", "5m"],
    { env },
  );
  if (result.exitCode !== 0) {
    return {
      ok: false,
      status: initial,
      reason: result.error ?? `agy sign-in exited with code ${result.exitCode ?? "unknown"}.`,
    };
  }
  const status = await probeAntigravityAuthStatus({ env, explicitPath: initial.binaryPath });
  return status.loggedIn
    ? { ok: true, status }
    : { ok: false, status, reason: status.reason ?? "agy sign-in did not complete." };
}

function formatModels(status: Pick<AntigravityAuthStatus, "models">): string {
  return status.models.length > 0
    ? ` · ${status.models.length} model${status.models.length === 1 ? "" : "s"} available`
    : "";
}

/** Sign in through Google's official agy CLI and leave token ownership there. */
export async function antigravitySubscriptionRoute(
  context: AntigravityAuthRouteContext,
): Promise<number> {
  const found = context.locateAntigravity?.() ?? findAntigravityBinary(context.env);
  if (!found.ok) {
    context.err(`${found.reason}\n`);
    return 1;
  }
  const status =
    context.probeAntigravityAuth !== undefined
      ? await context.probeAntigravityAuth()
      : await probeAntigravityAuthStatus({ env: context.env, explicitPath: found.path });
  if (status.loggedIn) {
    context.out(
      `Google Antigravity CLI found: ${found.path} (signed in${formatModels(status)})\n` +
        "Omega uses your Google Antigravity subscription by running the official agy CLI. Omega never reads, stores, or refreshes its token.\n",
    );
    return 0;
  }
  if (context.isTty !== true && context.runAntigravityLogin === undefined) {
    context.err(
      `Google Antigravity CLI found: ${found.path}, but it is not signed in yet. Run \\"agy\\" in an interactive terminal, then retry.\n`,
    );
    return 1;
  }
  context.out(
    `Google Antigravity CLI found: ${found.path} (not signed in yet)\nLaunching \\"agy\\" so you can sign in with your Google account...\n`,
  );
  const result =
    context.runAntigravityLogin !== undefined
      ? await context.runAntigravityLogin()
      : await runAntigravityAuthLogin({
          env: context.env,
          explicitPath: found.path,
          ...(context.isTty !== undefined ? { isTty: context.isTty } : {}),
        });
  if (!result.ok) {
    context.err(`${result.reason ?? "Google Antigravity sign-in did not complete."}\n`);
    return 1;
  }
  context.out(
    `Signed in to Google Antigravity via ${found.path}${formatModels(result.status)}.\n` +
      "Omega uses the official agy CLI for your subscription; agy owns token storage and refresh.\n",
  );
  return 0;
}

export function antigravityStatusLine(
  context: Pick<AntigravityAuthRouteContext, "env" | "locateAntigravity"> & {
    readonly status?: AntigravityAuthStatus;
  },
): string {
  const found = context.locateAntigravity?.() ?? findAntigravityBinary(context.env);
  if (!found.ok)
    return `  antigravity: not found on PATH (install agy from ${ANTIGRAVITY_INSTALL_URL})\n`;
  if (context.status?.loggedIn === true)
    return `  antigravity: ${found.path} (signed in via agy${formatModels(context.status)})\n`;
  return `  antigravity: ${found.path} (not signed in — run \\"agy\\" or \\"omega auth login --antigravity --oauth\\")\n`;
}
