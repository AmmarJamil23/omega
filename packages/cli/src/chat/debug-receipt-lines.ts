/**
 * OME-2613: internal routing and verification receipt lines stay out of default chat output.
 *
 * Slash-command receipts end with a workflow cockpit line (`workflow: task-tree: expected no; called no |
 * inspect=/route last --json | control=...`) and write turns end with a verify-tree one-liner
 * (`verify[fast] WARN · 3/4 checks · missing-verification-signal`). A new user cannot act on either, and
 * "WARN" reads like a failed answer. Both are shown only when the operator asks for them with `/verbose`
 * or `OMEGA_DEBUG=1`; `--json` output and `/route last --json` keep every receipt field unchanged.
 */

import type { ChatCommandIo, ChatOutputStream } from "./types.js";

const ANSI_SGR = /\x1b\[[0-9;]*m/gu;

/**
 * The raw workflow cockpit tail (`| inspect=/route last --json | control=/route …`). The user-term form that
 * OME-1135 screens print on purpose (`| details=… | change=/route`) is not matched.
 */
const COCKPIT_LINE = /\|\s*inspect=\/route last --json\s*\|\s*control=\S/u;
/** The verify-tree one-liner produced by `formatVerifyTreeOneLine`. */
const VERIFY_TREE_LINE = /^\s*verify\[[\w-]+\]\s+(?:PASS|WARN|FAIL|SKIP)\b/u;

/** True for one rendered line that is an internal routing or verification receipt. */
export function isDebugReceiptLine(line: string): boolean {
  const plain = line.replace(ANSI_SGR, "");
  return COCKPIT_LINE.test(plain) || VERIFY_TREE_LINE.test(plain);
}

/** Remove internal receipt lines from rendered chat text; text with none is returned unchanged. */
export function stripDebugReceiptLines(text: string): string {
  if (!text.includes("|") && !text.includes("verify[")) return text;
  const lines = text.split("\n");
  const kept = lines.filter((line) => !isDebugReceiptLine(line));
  return kept.length === lines.length ? text : kept.join("\n");
}

/** `OMEGA_DEBUG` turns the receipt lines on for the whole session. */
export function omegaDebugEnabled(env: NodeJS.ProcessEnv | Readonly<Record<string, string | undefined>> | undefined): boolean {
  const value = env?.["OMEGA_DEBUG"]?.trim().toLowerCase();
  return value === "1" || value === "true" || value === "yes" || value === "on";
}

/** Whether internal receipt lines are shown: `/verbose` is on, or `OMEGA_DEBUG` is set. */
export function debugReceiptLinesEnabled(input: {
  readonly verbose: boolean;
  readonly env?: NodeJS.ProcessEnv | Readonly<Record<string, string | undefined>> | undefined;
}): boolean {
  return input.verbose || omegaDebugEnabled(input.env);
}

/**
 * Wrap a chat io so every write drops internal receipt lines while `showDebug()` is false. Each write is
 * filtered on its own: receipts are written whole, and streamed answer text never carries these shapes.
 */
export function withDebugReceiptFilter<Io extends ChatCommandIo>(io: Io, showDebug: () => boolean): Io {
  const stdout: ChatOutputStream = io.stdout ?? process.stdout;
  // Terminal shape is read live, so a resize still reaches every surface that sizes its output. An absent
  // field stays undefined, which every reader already treats as "ask process.stdout".
  const filtered = {
    get isTTY() { return stdout.isTTY; },
    get columns() { return stdout.columns; },
    write: ((value: string | Uint8Array, ...rest: unknown[]) => {
      if (typeof value !== "string" || showDebug()) {
        return (stdout.write as (...args: unknown[]) => boolean)(value, ...rest);
      }
      const kept = stripDebugReceiptLines(value);
      if (kept.length === 0) {
        const callback = rest.find((arg): arg is () => void => typeof arg === "function");
        callback?.();
        return true;
      }
      return (stdout.write as (...args: unknown[]) => boolean)(kept, ...rest);
    }) as ChatOutputStream["write"],
  } as ChatOutputStream;
  return { ...io, stdout: filtered };
}

/** The one plain sentence a failed verification gets in default output. */
export function formatVerificationFailureSentence(receipt: {
  readonly verdict: string;
  readonly checksTotal: number;
  readonly checksPassed: number;
}): string | undefined {
  if (receipt.verdict !== "fail") return undefined;
  if (receipt.checksTotal === 0) return "Couldn't verify this answer: no check ran.";
  const failed = receipt.checksTotal - receipt.checksPassed;
  return `Couldn't verify this answer: ${failed} of ${receipt.checksTotal} checks failed (/verify status shows the checks).`;
}

/** Line mode: the verify-tree one-liner under /verbose or OMEGA_DEBUG; otherwise only a failure, as one sentence. */
export function verifyTreeReceiptLineForChat(
  receipt: { readonly verdict: string; readonly checksTotal: number; readonly checksPassed: number; readonly summaryLine: string },
  showDebug: boolean,
): string | undefined {
  return showDebug ? receipt.summaryLine : formatVerificationFailureSentence(receipt);
}

/** Full screen: drop receipt lines from a slash command's transcript text unless /verbose or OMEGA_DEBUG is on. */
export function stripDebugReceiptLinesUnless(
  text: string,
  input: Parameters<typeof debugReceiptLinesEnabled>[0],
): string {
  if (debugReceiptLinesEnabled(input)) return text;
  const stripped = stripDebugReceiptLines(text);
  return stripped === text ? text : stripped.replace(/\n{3,}/gu, "\n\n").replace(/\n+$/u, "");
}

/**
 * Full screen: the verify-tree message. A failure is one plain sentence everyone sees; any other verdict is
 * the one-liner, shown only under /verbose (or always with OMEGA_DEBUG).
 */
export function verifyTreeReceiptMessage(
  receipt: { readonly verdict: string; readonly checksTotal: number; readonly checksPassed: number; readonly summaryLine: string },
  env: Parameters<typeof omegaDebugEnabled>[0],
): { readonly text: string; readonly verboseOnly?: true } {
  if (omegaDebugEnabled(env)) return { text: receipt.summaryLine };
  const failure = formatVerificationFailureSentence(receipt);
  return failure !== undefined ? { text: failure } : { text: receipt.summaryLine, verboseOnly: true };
}
