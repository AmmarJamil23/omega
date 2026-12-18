import { spawn } from "node:child_process";

/**
 * Best-effort check for git-ignored paths in `workspaceRoot` using `git check-ignore --stdin -z`.
 * Returns an empty set outside a git repository or on any git error so mention completion fails open.
 */
export async function gitCheckIgnoredPaths(
  workspaceRoot: string,
  relPaths: readonly string[],
): Promise<ReadonlySet<string>> {
  if (relPaths.length === 0) return new Set();
  return await new Promise<ReadonlySet<string>>((resolve) => {
    let settled = false;
    const finish = (result: ReadonlySet<string>): void => {
      if (settled) return;
      settled = true;
      resolve(result);
    };
    try {
      const child = spawn("git", ["check-ignore", "--stdin", "-z"], {
        cwd: workspaceRoot,
        stdio: ["pipe", "pipe", "ignore"],
      });
      const chunks: Buffer[] = [];
      const timer = setTimeout(() => {
        try {
          child.kill();
        } catch {
          /* ignore */
        }
        finish(new Set());
      }, 1500);
      timer.unref?.();
      child.stdout?.on("data", (chunk: Buffer) => {
        chunks.push(chunk);
      });
      child.on("error", () => {
        clearTimeout(timer);
        finish(new Set());
      });
      child.on("close", (code) => {
        clearTimeout(timer);
        // git check-ignore exits 0 when at least one path is ignored, 1 when none are ignored, 128 outside git.
        if (code !== 0) {
          finish(new Set());
          return;
        }
        const out = Buffer.concat(chunks).toString("utf8");
        const ignored = new Set(out.split("\0").filter((p) => p.length > 0));
        finish(ignored);
      });
      child.stdin?.end(`${relPaths.join("\0")}\0`);
    } catch {
      finish(new Set());
    }
  });
}
