/**
 * item 2: `omega chat --worktree <name>` starts the chat in a git worktree of this repository.
 *
 * The worktree lives at `<repo>/.omega/worktrees/<name>` on the branch `omega/worktree/<name>`. The first
 * launch makes it from the current HEAD; later launches reopen it after taking an exclusive session lock.
 * Unlike the `/background coder` checkouts (temporary, swept after a day), these belong to the user: Omega
 * never removes them. `git worktree remove .omega/worktrees/<name>` does, when the user is done.
 */
import { constants, closeSync, existsSync, lstatSync, mkdirSync, openSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { execGit } from "./git-exec.js";
import { ensureOmegaDirGitignore, OMEGA_DIR_NAME } from "./omega-dir-gitignore.js";
import { listLiveSessions, type LiveSessionEntry } from "./live-sessions.js";

const GIT_METADATA_TIMEOUT_MS = 15_000;
const GIT_WORKTREE_ADD_TIMEOUT_MS = 120_000;

export const CHAT_WORKTREE_FLAG = "--worktree";
export const CHAT_WORKTREE_BRANCH_PREFIX = "omega/worktree/";

export type ChatWorktreeResult =
  | {
      readonly ok: true;
      readonly name: string;
      readonly path: string;
      readonly branch: string;
      readonly created: boolean;
      readonly repo: string;
      /** Releases this process's exclusive session lock. Shared readers do not own a lock. */
      readonly release: () => void;
    }
  | { readonly ok: false; readonly name: string; readonly reason: string };

/** A worktree name is one path segment of letters, digits, dot, dash or underscore (no leading dot). */
export function validChatWorktreeName(name: string): boolean {
  return /^[A-Za-z0-9_][A-Za-z0-9._-]{0,63}$/.test(name) && !name.includes("..") && !name.endsWith(".lock");
}

/** The `--worktree` value in argv (`--worktree name` or `--worktree=name`), when present. */
export function chatWorktreeArg(args: readonly string[]): { readonly present: boolean; readonly value?: string } {
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index]!;
    if (arg === CHAT_WORKTREE_FLAG) {
      const value = args[index + 1];
      return value === undefined || value.startsWith("--") ? { present: true } : { present: true, value };
    }
    if (arg.startsWith(`${CHAT_WORKTREE_FLAG}=`)) {
      const value = arg.slice(CHAT_WORKTREE_FLAG.length + 1);
      return value.length > 0 ? { present: true, value } : { present: true };
    }
  }
  return { present: false };
}

/** argv without `--worktree <name>` and without `--workspace <dir>`, so a caller can set `--workspace` itself. */
export function withoutWorktreeAndWorkspaceArgs(args: readonly string[]): string[] {
  const out: string[] = [];
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index]!;
    if (arg === CHAT_WORKTREE_FLAG || arg === "--workspace") {
      const value = args[index + 1];
      if (value !== undefined && !value.startsWith("--")) index += 1;
      continue;
    }
    if (arg.startsWith(`${CHAT_WORKTREE_FLAG}=`) || arg.startsWith("--workspace=")) continue;
    out.push(arg);
  }
  return out;
}

/**
 * Live sessions whose checkout contains `workspaceRoot`, excluding nested named worktrees when the
 * caller is in the repository's primary checkout. This catches two plain `omega chat` processes as
 * well as a second launch using `--workspace` directly; `--shared` is the explicit opt-in bypass.
 */
export async function liveSessionsUsingCheckout(input: {
  readonly workspaceRoot: string;
  readonly env?: NodeJS.ProcessEnv;
  readonly currentPid?: number;
}): Promise<readonly LiveSessionEntry[]> {
  const checkout = await resolveCheckout(input.workspaceRoot);
  if (checkout === undefined) return [];
  const sessions = listLiveSessions({ ...(input.env !== undefined ? { env: input.env } : {}), prune: true });
  const currentPid = input.currentPid ?? process.pid;
  const namedRoot = path.join(checkout.mainRepo, OMEGA_DIR_NAME, "worktrees");
  return sessions.filter((session) => {
    if (session.pid === currentPid) return false;
    const sessionWorkspace = path.resolve(session.workspace);
    if (!isWithin(checkout.repo, sessionWorkspace)) return false;
    // `.omega/worktrees/*` is physically below the primary checkout but is a separate git checkout.
    if (checkout.repo === checkout.mainRepo && isWithin(namedRoot, sessionWorkspace)) return false;
    return true;
  });
}

/** Make (or reopen) the named worktree of the repository that holds `workspaceRoot`. Never throws. */
export async function prepareChatWorktree(input: {
  readonly workspaceRoot: string;
  readonly name: string;
  /** Permit another live process to use this named worktree intentionally. */
  readonly shared?: boolean;
}): Promise<ChatWorktreeResult> {
  const name = input.name.trim();
  if (!validChatWorktreeName(name)) {
    return { ok: false, name, reason: `"${input.name}" is not a worktree name: use letters, digits, dot, dash or underscore (up to 64), not starting with a dot` };
  }
  const checkout = await resolveCheckout(input.workspaceRoot);
  if (checkout === undefined) {
    return { ok: false, name, reason: `${input.workspaceRoot} is not inside a git repository, so there is nothing to make a worktree of` };
  }
  const mainRepo = checkout.mainRepo;
  const worktreePath = path.join(mainRepo, ".omega", "worktrees", name);
  const branch = `${CHAT_WORKTREE_BRANCH_PREFIX}${name}`;
  // A repository can commit `.omega` as a link to anywhere: never make a checkout through one. In a real
  // `.omega/`, write its self-ignoring `.gitignore` first so the new checkout never shows in `git status`.
  const omegaDir = path.join(mainRepo, OMEGA_DIR_NAME);
  if (!isRealDirectoryOrAbsent(omegaDir)) {
    return { ok: false, name, reason: `${omegaDir} is not a plain folder (a link?), so no worktree is made through it` };
  }
  ensureOmegaDirGitignore(omegaDir);

  const lock = acquireChatWorktreeLock(mainRepo, name, worktreePath, input.shared === true);
  if (!lock.ok) return { ok: false, name, reason: lock.reason };
  try {
    const registered = await registeredWorktrees(mainRepo);
    if (registered.has(path.resolve(worktreePath)) && existsSync(worktreePath)) {
      return {
        ok: true,
        name,
        path: worktreePath,
        branch: registered.get(path.resolve(worktreePath)) ?? branch,
        created: false,
        repo: mainRepo,
        release: lock.release
      };
    }
    if (existsSync(worktreePath)) {
      lock.release();
      return { ok: false, name, reason: `${worktreePath} exists but is not a git worktree; move it away or pick another name` };
    }
    if (!lock.owned) {
      lock.release();
      return { ok: false, name, reason: `${worktreePath} is locked by a shared session, but the worktree is missing` };
    }
    const branchExists = (await git(mainRepo, ["rev-parse", "--verify", "--quiet", `refs/heads/${branch}`])) !== undefined;
    try {
      // Drop stale registrations (a worktree folder deleted by hand) so the add below is not refused.
      await git(mainRepo, ["worktree", "prune"]);
      const addArgs = branchExists
        ? ["-C", mainRepo, "worktree", "add", worktreePath, branch]
        : ["-C", mainRepo, "worktree", "add", "-b", branch, worktreePath, "HEAD"];
      await execGit(addArgs, { cwd: mainRepo, timeoutMs: GIT_WORKTREE_ADD_TIMEOUT_MS });
    } catch (error) {
      lock.release();
      return { ok: false, name, reason: `git worktree add failed: ${errorText(error)}` };
    }
    return { ok: true, name, path: worktreePath, branch, created: true, repo: mainRepo, release: lock.release };
  } catch (error) {
    lock.release();
    return { ok: false, name, reason: `could not prepare worktree: ${errorText(error)}` };
  }
}

/** The one line a chat prints when it starts in a worktree. */
export function formatChatWorktreeNotice(result: Extract<ChatWorktreeResult, { ok: true }>): string {
  return `${result.created ? "Made" : "Reopened"} worktree ${result.name} at ${result.path} (branch ${result.branch}). Remove it when done: git worktree remove ${path.relative(result.repo, result.path) || result.path}\n`;
}

interface ChatWorktreeLock {
  readonly ok: true;
  readonly owned: boolean;
  readonly release: () => void;
}

interface ChatWorktreeLockFailure {
  readonly ok: false;
  readonly reason: string;
}

function acquireChatWorktreeLock(repo: string, name: string, worktreePath: string, shared: boolean): ChatWorktreeLock | ChatWorktreeLockFailure {
  const lockDir = path.join(repo, OMEGA_DIR_NAME, "worktree-locks");
  const lockPath = path.join(lockDir, `${name}.lock`);
  try {
    // The parent is runtime state under `.omega`, which is already checked for symlink safety above.
    requireDirectory(lockDir);
  } catch (error) {
    return { ok: false, reason: `could not create the session lock for ${worktreePath}: ${errorText(error)}` };
  }
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const token = randomUUID();
    try {
      const fd = openSync(lockPath, constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY, 0o600);
      try {
        writeFileSync(fd, `${JSON.stringify({ pid: process.pid, token, startedAt: new Date().toISOString() })}\n`);
      } finally {
        closeSync(fd);
      }
      return { ok: true, owned: true, release: () => releaseChatWorktreeLock(lockPath, token) };
    } catch (error) {
      if ((error as NodeJS.ErrnoException | undefined)?.code !== "EEXIST") {
        return { ok: false, reason: `could not create the session lock for ${worktreePath}: ${errorText(error)}` };
      }
      const holder = readChatWorktreeLock(lockPath);
      if (holder === undefined) {
        return { ok: false, reason: `${worktreePath} has an unreadable session lock; remove ${lockPath} only after confirming no Omega chat is using it` };
      }
      if (holder.pid > 0 && !isProcessAlive(holder.pid)) {
        if (!removeStaleLock(lockPath)) {
          return { ok: false, reason: `${worktreePath} has a stale session lock that could not be removed: ${lockPath}` };
        }
        continue;
      }
      if (shared) return { ok: true, owned: false, release: () => undefined };
      const holderText = holder.pid > 0 ? `process ${holder.pid}` : "another process";
      return { ok: false, reason: `${worktreePath} is already in use by ${holderText}; rerun with --shared to intentionally share it` };
    }
  }
  return { ok: false, reason: `${worktreePath} session lock changed while it was being acquired; try again` };
}

function readChatWorktreeLock(file: string): { readonly pid: number; readonly token: string } | undefined {
  try {
    const parsed: unknown = JSON.parse(readFileSync(file, "utf8"));
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) return undefined;
    const value = parsed as { pid?: unknown; token?: unknown };
    return typeof value.pid === "number" && Number.isInteger(value.pid) && typeof value.token === "string"
      ? { pid: value.pid, token: value.token }
      : undefined;
  } catch {
    return undefined;
  }
}

function releaseChatWorktreeLock(file: string, token: string): void {
  try {
    const holder = readChatWorktreeLock(file);
    if (holder?.token === token) unlinkSync(file);
  } catch {
    // A process exit must never be held up by best-effort lock cleanup.
  }
}

function removeStaleLock(file: string): boolean {
  try {
    const info = lstatSync(file);
    if (!info.isFile() || info.isSymbolicLink() || info.nlink !== 1) return false;
    unlinkSync(file);
    return true;
  } catch {
    return false;
  }
}

function requireDirectory(dir: string): void {
  const info = lstatSync(dir, { throwIfNoEntry: false });
  if (info !== undefined) {
    if (!info.isDirectory() || info.isSymbolicLink()) throw new Error(`${dir} is not a plain folder`);
    return;
  }
  const parent = path.dirname(dir);
  if (parent !== dir) requireDirectory(parent);
  try {
    mkdirSync(dir, { mode: 0o700 });
  } catch (error) {
    if ((error as NodeJS.ErrnoException | undefined)?.code !== "EEXIST") throw error;
    const made = lstatSync(dir);
    if (!made.isDirectory() || made.isSymbolicLink()) throw new Error(`${dir} is not a plain folder`);
  }
}

function isProcessAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException | undefined)?.code === "EPERM";
  }
}

async function resolveCheckout(workspaceRoot: string): Promise<{ readonly repo: string; readonly mainRepo: string } | undefined> {
  const repo = await git(workspaceRoot, ["rev-parse", "--show-toplevel"]);
  if (repo === undefined) return undefined;
  const commonDir = await git(repo, ["rev-parse", "--path-format=absolute", "--git-common-dir"]);
  const resolvedRepo = path.resolve(repo);
  return {
    repo: resolvedRepo,
    mainRepo: commonDir !== undefined && path.basename(commonDir) === ".git" ? path.resolve(path.dirname(commonDir)) : resolvedRepo
  };
}

async function registeredWorktrees(repo: string): Promise<Map<string, string | undefined>> {
  const out = new Map<string, string | undefined>();
  const listing = await git(repo, ["worktree", "list", "--porcelain"]);
  if (listing === undefined) return out;
  let current: string | undefined;
  for (const line of listing.split("\n")) {
    if (line.startsWith("worktree ")) {
      current = path.resolve(line.slice("worktree ".length));
      out.set(current, undefined);
    } else if (line.startsWith("branch ") && current !== undefined) {
      out.set(current, line.slice("branch ".length).replace(/^refs\/heads\//, ""));
    }
  }
  return out;
}

async function git(cwd: string, args: readonly string[]): Promise<string | undefined> {
  try {
    return (await execGit(["-C", cwd, ...args], { cwd, timeoutMs: GIT_METADATA_TIMEOUT_MS })).trim();
  } catch {
    return undefined;
  }
}

function isRealDirectoryOrAbsent(dir: string): boolean {
  try {
    return lstatSync(dir).isDirectory();
  } catch (error) {
    return (error as NodeJS.ErrnoException | undefined)?.code === "ENOENT";
  }
}

function isWithin(root: string, candidate: string): boolean {
  const relative = path.relative(path.resolve(root), path.resolve(candidate));
  return relative === "" || (relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative));
}

function errorText(error: unknown): string {
  return (error instanceof Error ? error.message : String(error)).replace(/\s+/g, " ").slice(0, 200);
}
