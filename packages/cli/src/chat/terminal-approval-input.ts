import { createReadStream } from "node:fs";
import { createInterface } from "node:readline";
import type { ChatCommandIo } from "./types.js";

/**
 * Return a control-line reader backed by the controlling terminal when chat input is a pipe.
 * The pipe remains reserved for prompts; approvals are answered on `/dev/tty` (or `CONIN$` on
 * Windows), so a scripted prompt cannot accidentally consume the approval answer.
 */
export function createTerminalApprovalReader(io: ChatCommandIo): (() => Promise<string | undefined>) | undefined {
  if (io.stdin !== undefined || io.stdinIsTty === true) return undefined;
  const stdoutIsTty = io.stdout?.isTTY ?? process.stdout.isTTY === true;
  if (!stdoutIsTty || process.stdin.isTTY === true) return undefined;
  const device = process.platform === "win32" ? "CONIN$" : "/dev/tty";
  return async () => {
    let input: ReturnType<typeof createReadStream> | undefined;
    let reader: ReturnType<typeof createInterface> | undefined;
    try {
      input = createReadStream(device, { encoding: "utf8" });
      reader = createInterface({ input, crlfDelay: Infinity, terminal: false });
      return await new Promise<string | undefined>((resolve) => {
        let settled = false;
        const finish = (value: string | undefined): void => {
          if (settled) return;
          settled = true;
          resolve(value);
        };
        reader!.once("line", (line: string) => finish(line));
        reader!.once("close", () => finish(undefined));
        input!.once("error", () => finish(undefined));
      });
    } catch {
      return undefined;
    } finally {
      reader?.close();
      input?.destroy();
    }
  };
}
