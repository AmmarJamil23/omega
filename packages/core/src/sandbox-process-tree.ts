import { execFileSync } from "node:child_process";

/** Kill a Windows command and every descendant without assuming a POSIX process group exists. */
export function terminateProcessTree(
  pid: number | undefined,
  signal: NodeJS.Signals,
  platform: NodeJS.Platform = process.platform,
  taskkill: (pid: number, force: boolean) => void = (target, force) => {
    execFileSync("taskkill.exe", ["/PID", String(target), "/T", ...(force ? ["/F"] : [])], {
      stdio: "ignore",
      timeout: 2_000,
    });
  },
): void {
  if (pid === undefined || platform !== "win32") return;
  try {
    taskkill(pid, signal === "SIGKILL");
  } catch {
    // The process may already be gone; close/error handlers perform final resolution.
  }
}
