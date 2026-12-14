import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { InMemoryDurableRunStore, InMemoryMemoryStore } from "@omega/core";
import { describe, expect, it } from "vitest";
import { chatCommand } from "../chat-command.js";
import {
  debugReceiptLinesEnabled,
  formatVerificationFailureSentence,
  isDebugReceiptLine,
  stripDebugReceiptLines,
  stripDebugReceiptLinesUnless,
  verifyTreeReceiptLineForChat,
  verifyTreeReceiptMessage,
  withDebugReceiptFilter,
} from "./debug-receipt-lines.js";
import { buildWorkflowCockpitSummary, formatWorkflowCockpitSummary, formatWorkflowCockpitSummaryForUser } from "./workflow-cockpit-summary.js";
import { formatVerifyTreeOneLine } from "./verify-tree.js";

const COCKPIT = "  workflow: task-tree: expected no; called no | inspect=/route last --json | control=/route elastic|auto|direct|organism|society";
const VERIFY = "  verify[fast] WARN · 3/4 checks · missing-verification-signal";

describe("OME-2613 debug receipt lines", () => {
  it("recognises the cockpit and verify-tree lines, with or without color", () => {
    expect(isDebugReceiptLine(COCKPIT)).toBe(true);
    expect(isDebugReceiptLine(`\x1b[2m${COCKPIT}\x1b[0m`)).toBe(true);
    expect(isDebugReceiptLine(VERIFY)).toBe(true);
    expect(isDebugReceiptLine("  verify[deep] FAIL · 1/2 checks")).toBe(true);
    expect(isDebugReceiptLine("The answer is 4.")).toBe(false);
    expect(isDebugReceiptLine("Couldn't verify this answer: no check ran.")).toBe(false);
    expect(isDebugReceiptLine("  /verify status shows the last receipt")).toBe(false);
  });

  it("matches what the real formatters print, but not the OME-1135 user-term form", () => {
    const summary = buildWorkflowCockpitSummary(undefined);
    expect(isDebugReceiptLine(`  workflow: ${formatWorkflowCockpitSummary(summary)}`)).toBe(true);
    expect(isDebugReceiptLine(`  Workflow: ${formatWorkflowCockpitSummaryForUser(summary)}`)).toBe(false);
    const verify = formatVerifyTreeOneLine({
      mode: "fast", verdict: "warn", securityRefusalShortCircuit: false, findings: [{ code: "missing-verification-signal" }] as never,
      checksPassed: 3, checksTotal: 4, checks: [], rounds: [], rollbacksPerformed: 0,
    } as never);
    expect(isDebugReceiptLine(`  ${verify}`)).toBe(true);
  });

  it("strips only the receipt lines and leaves other text byte-identical", () => {
    const text = `\n  cost: $0.01\n${COCKPIT}\n  tokens: 12\n`;
    expect(stripDebugReceiptLines(text)).toBe("\n  cost: $0.01\n  tokens: 12\n");
    expect(stripDebugReceiptLines("plain | text\n")).toBe("plain | text\n");
  });

  it("is on under /verbose or OMEGA_DEBUG", () => {
    expect(debugReceiptLinesEnabled({ verbose: false, env: {} })).toBe(false);
    expect(debugReceiptLinesEnabled({ verbose: true, env: {} })).toBe(true);
    expect(debugReceiptLinesEnabled({ verbose: false, env: { OMEGA_DEBUG: "1" } })).toBe(true);
    expect(debugReceiptLinesEnabled({ verbose: false, env: { OMEGA_DEBUG: "true" } })).toBe(true);
    expect(debugReceiptLinesEnabled({ verbose: false, env: { OMEGA_DEBUG: "0" } })).toBe(false);
  });

  it("filters writes through a wrapped io and follows the toggle live", () => {
    const out: string[] = [];
    let verbose = false;
    const io = withDebugReceiptFilter({ stdout: { write: (value: string) => (out.push(value), true), columns: 80 } }, () => verbose);
    expect(io.stdout?.columns).toBe(80);
    io.stdout?.write(`${COCKPIT}\n`);
    io.stdout?.write(`answer\n${VERIFY}\n`);
    verbose = true;
    io.stdout?.write(`${COCKPIT}\n`);
    expect(out).toEqual(["answer\n", `${COCKPIT}\n`]);
  });

  it("tells a real verification failure in one plain sentence and says nothing for a warning", () => {
    expect(formatVerificationFailureSentence({ verdict: "warn", checksPassed: 3, checksTotal: 4 })).toBeUndefined();
    expect(formatVerificationFailureSentence({ verdict: "pass", checksPassed: 4, checksTotal: 4 })).toBeUndefined();
    expect(formatVerificationFailureSentence({ verdict: "fail", checksPassed: 0, checksTotal: 0 })).toBe("Couldn't verify this answer: no check ran.");
    expect(formatVerificationFailureSentence({ verdict: "fail", checksPassed: 1, checksTotal: 3 }))
      .toBe("Couldn't verify this answer: 2 of 3 checks failed (/verify status shows the checks).");
  });
});

describe("OME-2613 verify-tree and full-screen helpers", () => {
  const warn = { verdict: "warn", checksPassed: 3, checksTotal: 4, summaryLine: VERIFY.trim() };
  const fail = { verdict: "fail", checksPassed: 0, checksTotal: 0, summaryLine: "verify[fast] FAIL · 0/0 checks" };

  it("line mode prints the one-liner only when asked, and a failure as one sentence", () => {
    expect(verifyTreeReceiptLineForChat(warn, false)).toBeUndefined();
    expect(verifyTreeReceiptLineForChat(warn, true)).toBe(warn.summaryLine);
    expect(verifyTreeReceiptLineForChat(fail, false)).toBe("Couldn't verify this answer: no check ran.");
  });

  it("full screen marks the one-liner /verbose-only, shows a failure plainly, and shows all under OMEGA_DEBUG", () => {
    expect(verifyTreeReceiptMessage(warn, {})).toEqual({ text: warn.summaryLine, verboseOnly: true });
    expect(verifyTreeReceiptMessage(fail, {})).toEqual({ text: "Couldn't verify this answer: no check ran." });
    expect(verifyTreeReceiptMessage(warn, { OMEGA_DEBUG: "1" })).toEqual({ text: warn.summaryLine });
  });

  it("full-screen slash output drops the cockpit line unless /verbose or OMEGA_DEBUG", () => {
    const text = `cost: $0.01\n\n${COCKPIT}`;
    expect(stripDebugReceiptLinesUnless(text, { verbose: false, env: {} })).toBe("cost: $0.01");
    expect(stripDebugReceiptLinesUnless(text, { verbose: true, env: {} })).toBe(text);
    expect(stripDebugReceiptLinesUnless(text, { verbose: false, env: { OMEGA_DEBUG: "1" } })).toBe(text);
  });
});

describe("OME-2613 line-mode chat output", () => {
  async function runChat(lines: readonly string[], extraEnv: Record<string, string> = {}): Promise<string> {
    const dir = mkdtempSync(path.join(tmpdir(), "omega-ome2613-"));
    const home = path.join(dir, "home");
    const workspace = path.join(dir, "project");
    try {
      mkdirSync(home);
      mkdirSync(workspace);
      const chunks: string[] = [];
      const code = await chatCommand(["--backend", "echo", "--no-tui"], {
        isTty: false,
        workspace,
        env: { OMEGA_HOME: home, HOME: home, PATH: process.env.PATH ?? "", OMEGA_MODELS_DEV_REFRESH: "0", OMEGA_NO_UPDATE_CHECK: "1", ...extraEnv } as NodeJS.ProcessEnv,
        memory: new InMemoryMemoryStore(),
        sessionStore: new InMemoryDurableRunStore(),
        sleep: async () => {},
        stdout: { write: (chunk: string) => (chunks.push(String(chunk)), true) } as never,
        stdin: (async function* () { for (const line of [...lines, "/exit"]) yield `${line}\n`; })() as never,
      });
      expect(code).toBe(0);
      return chunks.join("").replace(/\x1b\[[0-9;]*m/g, "");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }

  const SCRIPT = ["write hello into notes.txt", "/plan add a readme", "/cost", "/tasks", "/new"];

  it("prints no routing or verification receipt lines by default after /plan, /cost, /tasks, /new and a turn", async () => {
    const text = await runChat(SCRIPT);
    const leaked = text.split("\n").filter(isDebugReceiptLine);
    expect(leaked, text).toEqual([]);
    expect(text).not.toContain("inspect=/route last --json | control=");
  }, 120_000);

  it("still prints the receipt lines with OMEGA_DEBUG=1 and after /verbose on", async () => {
    const debug = await runChat(SCRIPT, { OMEGA_DEBUG: "1" });
    expect(debug.split("\n").filter(isDebugReceiptLine).length, debug).toBeGreaterThan(0);
    const verbose = await runChat(["/verbose on", ...SCRIPT]);
    expect(verbose.split("\n").filter(isDebugReceiptLine).length, verbose).toBeGreaterThan(0);
  }, 120_000);

  it("keeps the receipt fields in --json slash output", async () => {
    const text = await runChat(["hello", "/cost --json"]);
    const cost = text.split("\n").find((line) => line.startsWith("{\"cost\""));
    expect(cost, text).toContain("\"inspect\":\"/route last --json\"");
  }, 120_000);
});
