import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import React from "react";
import { render } from "ink-testing-library";
import { afterAll, describe, expect, it, vi } from "vitest";
import {
  InMemoryMemoryStore,
  NoopSandbox,
  assembleContextPack,
  createEvidenceLedger,
  type AgentSpec,
  type Message,
  type RunOutput,
  type ToolApprovalRequest
} from "@omega/core";
import { writeApprovalPreview } from "./approval-edit-preview.js";
import {
  makeChatApproveTool,
  outsideWorkspacePathForCommand,
  summarizeShellHeredocs
} from "./approval-gate.js";
import { ApprovalOverlay } from "./tui/components/ApprovalOverlay.js";
import { defaultTuiTheme } from "./tui/theme.js";
import { MessageLine } from "./tui/components/MessageLine.js";
import { decideOrganismWorkflowChoice, READ_ONLY_REPOSITORY_INVENTORY_DIRECT_REASON } from "./organism-workflow-choice/decision.js";
import { chatMemoryPolicy } from "./agent-runtime.js";
import { recordClosedLoopActionEpisode } from "../living-memory-hook.js";
import { createRewindCheckpointStore } from "./rewind-checkpoints.js";
import { createRewindSlashCommand } from "./rewind-surface.js";
import { CHAT_COMMAND_PALETTE } from "./command-palette.js";
import { executeChatPlan, renderChatPlanReceipt, type ChatPlan } from "../chat-plan.js";
import { createPlanSlashCommand } from "./plan-surface.js";
import { deterministicSynthesisCapacityRequired } from "./tui/live-controller.js";
import { extractChangedFilesFromToolResults, extractShellWrittenPaths } from "./verify-tree.js";
import { createTrajectDbBridge } from "./trajectdb-bridge.js";

const tempDirs: string[] = [];
function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(path.join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterAll(() => {
  for (const dir of tempDirs) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("approval diff viewer (>80 lines) and long-command unlock", () => {
  it("retains full diffs for 79, 80, 90, 200-line writes and 100-line rewrites when unlimited", () => {
    for (const count of [79, 80, 90, 200]) {
      const content = `${Array.from({ length: count }, (_, i) => `VALUE_${String(i + 1).padStart(3, "0")} = ${i + 1}`).join("\n")}\n`;
      const full = writeApprovalPreview(`values${count}.py`, undefined, content, Number.POSITIVE_INFINITY);
      expect(full).not.toContain("more diff lines");
      expect(full).toContain(`+VALUE_${String(count).padStart(3, "0")} = ${count}`);
    }

    const oldBody = `${Array.from({ length: 100 }, (_, i) => `OLD_${i + 1}`).join("\n")}\n`;
    const newBody = `${Array.from({ length: 100 }, (_, i) => `NEW_${i + 1}`).join("\n")}\n`;
    const rewrite = writeApprovalPreview("rewrite.py", oldBody, newBody, Number.POSITIVE_INFINITY);
    expect(rewrite).not.toContain("more diff lines");
    expect(rewrite).toContain("-OLD_1");
    expect(rewrite).toContain("+NEW_1");
    expect(rewrite).toContain("+NEW_100");
  });

  it("blocks early approval on a 90-line write and unlocks once after paging to the end", async () => {
    const content = `${Array.from({ length: 90 }, (_, i) => `VALUE_${String(i + 1).padStart(3, "0")} = ${i + 1}`).join("\n")}\n`;
    const detail = writeApprovalPreview("values90.py", undefined, content, Number.POSITIVE_INFINITY);
    const decisions: string[] = [];
    const { stdin, lastFrame, unmount } = render(
      React.createElement(ApprovalOverlay, {
        theme: defaultTuiTheme,
        columns: 120,
        rows: 40,
        request: {
          id: "req-90",
          command: "write values90.py",
          detail,
          risk: "high",
          kind: "file_edit",
          factor: "file_edit",
          allowedDecisions: ["deny", "once", "session"]
        },
        onDecide: (decision) => { decisions.push(decision); }
      })
    );
    await new Promise((r) => setTimeout(r, 600));
    // Early approval must be refused
    stdin.write("1");
    await new Promise((r) => setTimeout(r, 40));
    expect(decisions).toEqual([]);

    // Open full view, page to end, and approve once directly
    stdin.write("v");
    await new Promise((r) => setTimeout(r, 40));
    for (let i = 0; i < 6; i += 1) {
      stdin.write(" ");
      await new Promise((r) => setTimeout(r, 25));
    }
    expect(lastFrame() ?? "").toContain("VALUE_090 = 90");
    stdin.write("1");
    await new Promise((r) => setTimeout(r, 40));
    expect(decisions).toEqual(["once"]);
    unmount();
  });

  it("shows the unlock tip up front on long command cards", async () => {
    const longCmd = Array.from({ length: 40 }, (_, i) => `echo "line_${i + 1}"`).join("\n");
    const { lastFrame, unmount } = render(
      React.createElement(ApprovalOverlay, {
        theme: defaultTuiTheme,
        columns: 120,
        rows: 36,
        request: {
          id: "req-long-cmd",
          command: longCmd,
          risk: "high",
          allowedDecisions: ["deny", "once"]
        },
        onDecide: () => {}
      })
    );
    await new Promise((r) => setTimeout(r, 40));
    expect(lastFrame() ?? "").toContain("press v or ctrl-o and page through hidden lines");
    unmount();
  });
});

describe("broad-review classifier preserves write tools for file-output prompts", () => {
  it("does not strip write tools on inventory-to-csv or csv-summary file-output prompts", () => {
    const invChoice = decideOrganismWorkflowChoice({
      text: "Use the inventory MCP server to inspect all products and find every low-stock item. Write reorder.csv in this folder."
    });
    expect(invChoice.reason).not.toBe(READ_ONLY_REPOSITORY_INVENTORY_DIRECT_REASON);

    const csvChoice = decideOrganismWorkflowChoice({
      text: "Check all the CSV files in this folder and write summary.md with each file name and its row count."
    });
    expect(csvChoice.reason).not.toBe(READ_ONLY_REPOSITORY_INVENTORY_DIRECT_REASON);
  });

  it("keeps genuine read-only repository reviews on the read-only route", () => {
    const reviewChoice = decideOrganismWorkflowChoice({
      text: "Inventory every module in this repository without making any code changes."
    });
    expect(reviewChoice.reason).toBe(READ_ONLY_REPOSITORY_INVENTORY_DIRECT_REASON);
  });
});

describe("recall gate does not inject grounded-no-support on unrelated follow-up questions", () => {
  it("omits grounded-no-support on turn 2 general and file questions when recall is unrelated", async () => {
    const memory = new InMemoryMemoryStore({ embedder: null, lexical: true });
    await memory.put({
      scope: "session",
      sessionId: "s-capitals",
      workspaceId: "w-capitals",
      agentId: "omega-chat",
      content: "User asked: What is the capital of Japan? Assistant answered: Tokyo.",
      tags: ["conversation"],
      importance: 0.8
    });
    const agent: AgentSpec = {
      id: "omega-chat",
      name: "Omega Chat",
      instructions: "Answer helpfully.",
      model: "test-model",
      tools: [],
      memory: chatMemoryPolicy()
    };

    const packGeneral = await assembleContextPack({
      memory,
      agent,
      context: { agent, sessionId: "s-capitals", runId: "r2", traceId: "t2", workspaceId: "w-capitals" },
      input: { input: "What is the capital of France?", workspaceId: "w-capitals" }
    });
    expect(packGeneral.answerPolicy ?? "").not.toContain("grounded-no-support");

    const packFile = await assembleContextPack({
      memory,
      agent,
      context: { agent, sessionId: "s-capitals", runId: "r3", traceId: "t3", workspaceId: "w-capitals" },
      input: { input: "What release date does notes.txt give?", workspaceId: "w-capitals" }
    });
    expect(packFile.answerPolicy ?? "").not.toContain("grounded-no-support");
  });

  it("does not record memory abstention refusals as successful action episodes", async () => {
    const memory = new InMemoryMemoryStore({ embedder: null, lexical: true });
    await recordClosedLoopActionEpisode({
      enabled: true,
      memory,
      tenant: { workspaceId: "w1", agentId: "omega-chat" },
      agentId: "omega-chat",
      task: "What is the capital of France?",
      outcome: "success",
      summary: "no information available."
    });
    const records = await memory.list();
    expect(records.some((r) => r.content.includes("[SUCCESS"))).toBe(false);
  });
});

describe("bare /rewind safety, managed-path scoping, and redo backup", () => {
  it("leaves user-edited and user-created files untouched on bare /rewind 1 and scopes --files to managed paths", async () => {
    const dir = makeTempDir("omega-rewind-safe-");
    writeFileSync(path.join(dir, "palette.txt"), "teal\n");
    writeFileSync(path.join(dir, "todo.txt"), "buy milk\n");

    const store = createRewindCheckpointStore({ workspaceRoot: dir });
    store.beginTurn();
    await store.ensureCheckpointForActiveTurn({ label: "file_write" });
    store.trackManagedPath("palette.txt");
    writeFileSync(path.join(dir, "palette.txt"), "coral\n");

    // User edits todo.txt and creates notes.txt outside Omega
    writeFileSync(path.join(dir, "todo.txt"), "buy milk\ncall mom\n");
    writeFileSync(path.join(dir, "notes.txt"), "private user note\n");

    const history: Message[] = [
      { role: "user", content: "change palette.txt to coral" },
      { role: "assistant", content: "Done." }
    ];
    let output = "";
    const cmd = createRewindSlashCommand({
      io: { stdout: { write: (text: string) => { output += text; return true; } } },
      json: false,
      getHistory: () => history,
      afterRewind: async () => {},
      checkpointStore: store,
      workspaceRoot: dir
    });

    // Bare /rewind 1 must be conversation-only and leave all workspace files untouched
    await cmd.run("/rewind 1", undefined as never);
    expect(readFileSync(path.join(dir, "palette.txt"), "utf8")).toBe("coral\n");
    expect(readFileSync(path.join(dir, "todo.txt"), "utf8")).toBe("buy milk\ncall mom\n");
    expect(readFileSync(path.join(dir, "notes.txt"), "utf8")).toBe("private user note\n");
    expect(output).toContain("conversation");

    // Explicit checkpoint restore only restores agent-managed palette.txt, leaving todo.txt and notes.txt untouched
    const store2 = createRewindCheckpointStore({ workspaceRoot: dir });
    writeFileSync(path.join(dir, "palette.txt"), "teal\n");
    store2.beginTurn();
    await store2.ensureCheckpointForActiveTurn({ label: "file_write" });
    store2.trackManagedPath("palette.txt");
    writeFileSync(path.join(dir, "palette.txt"), "coral\n");
    writeFileSync(path.join(dir, "todo.txt"), "buy milk\ncall mom\n");
    writeFileSync(path.join(dir, "notes.txt"), "private user note\n");

    const restored = await store2.restoreRewind(1, { dryRun: false, trimTurns: false });
    expect(restored.applied).toBe(true);
    expect(readFileSync(path.join(dir, "palette.txt"), "utf8")).toBe("teal\n");
    expect(readFileSync(path.join(dir, "todo.txt"), "utf8")).toBe("buy milk\ncall mom\n");
    expect(readFileSync(path.join(dir, "notes.txt"), "utf8")).toBe("private user note\n");

    // Redo restores the pre-rewind backup
    const redone = await store2.redoLastRestore?.();
    expect(redone?.applied).toBe(true);
    expect(readFileSync(path.join(dir, "palette.txt"), "utf8")).toBe("coral\n");

    const rewindHelp = CHAT_COMMAND_PALETTE.find(([name]) => name === "/rewind")?.[1] ?? "";
    expect(rewindHelp).toContain("--conversation|--files|--both");
  });
});

describe("/plan denial stops plan and never marks denied steps done", () => {
  it("marks plan-gate denial as denied, sets aborted=true, and stops later steps", async () => {
    const plan: ChatPlan = {
      kind: "omega-chat-plan/v0",
      goal: "backup then edit fruit.txt",
      steps: [
        { id: 1, title: "Back up fruit.txt", intent: "cp fruit.txt fruit.bak", risk: "high", reversible: false, reversibility: "manual" },
        { id: 2, title: "Edit fruit.txt", intent: "replace pear with banana", risk: "low", reversible: true, reversibility: "undo" }
      ]
    };
    const ran: number[] = [];
    const exec = await executeChatPlan(plan, {
      confirm: async () => "denied",
      runStep: async (step) => {
        ran.push(step.id);
        return "done";
      }
    });
    expect(exec.aborted).toBe(true);
    expect(ran).toEqual([]);
    expect(exec.steps).toHaveLength(1);
    expect(exec.steps[0]?.status).toBe("denied");
    const receipt = renderChatPlanReceipt(exec);
    expect(receipt).toContain("plan aborted");
    expect(receipt).toContain("1 denied");
    expect(receipt).not.toContain("✓ 1.");
  });

  it("marks in-step tool denial as denied and stops subsequent auto-edit steps in --json", async () => {
    let stdout = "";
    const history: Message[] = [];
    const ranPrompts: string[] = [];
    const cmd = createPlanSlashCommand({
      io: { stdout: { write: (text: string) => { stdout += text; return true; } } },
      json: true,
      getHistory: () => history,
      runModel: async (prompt): Promise<RunOutput> => {
        ranPrompts.push(prompt);
        if (ranPrompts.length === 1) {
          return {
            id: "r-plan",
            agentId: "omega-chat",
            sessionId: "s-plan",
            messages: [],
            learningItems: [],
            memoriesWritten: [],
            content: JSON.stringify({
              goal: "backup then edit fruit.txt",
              steps: [
                { id: 1, title: "Back up fruit.txt", intent: "run cp fruit.txt fruit.bak", risk: "low", reversible: true, reversibility: "undo" },
                { id: 2, title: "Edit fruit.txt", intent: "change pear to banana", risk: "low", reversible: true, reversibility: "undo" }
              ]
            }),
            toolResults: [],
            usage: { inputTokens: 10, outputTokens: 10, totalTokens: 20 },
            traceId: "t1"
          };
        }
        return {
          id: "r-step1",
          agentId: "omega-chat",
          sessionId: "s-plan",
          messages: [],
          learningItems: [],
          memoriesWritten: [],
          content: "Backup blocked by operator denial; fruit.txt was not copied.",
          toolResults: [
            {
              id: "tc-1",
              name: "shell",
              ok: false,
              content: "Declined: the operator chose deny on the approval prompt for this high-risk command.",
              error: "Declined: the operator chose deny"
            }
          ],
          usage: { inputTokens: 10, outputTokens: 10, totalTokens: 20 },
          traceId: "t2"
        };
      },
      confirmStep: async () => "approved",
      persistTranscript: async () => {}
    });

    await cmd.run("/plan backup then edit fruit.txt --json", undefined as never);
    expect(ranPrompts).toHaveLength(2); // plan generation + step 1 only; step 2 never ran
    const execLine = stdout.split("\n").find((l) => l.includes("\"planExecution\""));
    expect(execLine).toBeDefined();
    const parsed = JSON.parse(execLine!) as { planExecution: { aborted: boolean; steps: Array<{ status: string }> } };
    expect(parsed.planExecution.aborted).toBe(true);
    expect(parsed.planExecution.steps.map((s) => s.status)).toEqual(["denied"]);
  });
});

describe("outside-workspace path check ignores quoted / patterns in sed, awk, grep", () => {
  it("does not flag sed/awk/grep slash patterns while still flagging /etc/hostname", () => {
    const dir = makeTempDir("omega-sed-path-");
    const sandbox = new NoopSandbox();
    const io = { workspaceRoot: dir };
    const check = (command: string) =>
      outsideWorkspacePathForCommand(
        { toolName: "shell", arguments: { command } } as unknown as ToolApprovalRequest,
        sandbox as never,
        io as never
      );

    expect(check("sed -n '/def test_summary(self)/,/def test_export_config/p' test_spend.py")).toBeUndefined();
    expect(check("sed -n '/^class numeric_range/,/^def /p' test_spend.py")).toBeUndefined();
    expect(check("awk '/def test_/ {print NR}' test_spend.py")).toBeUndefined();
    expect(check("grep -n '/api/v1' test_spend.py")).toBeUndefined();
    expect(check("sed -n '1p' /etc/hostname")).toBe("/etc/hostname");
  });
});

describe("exact-answer arithmetic and local shell compute evidence", () => {
  it("accepts shell arithmetic echo $((110 + 93)) as computeObserved in the evidence ledger", () => {
    const ledger = createEvidenceLedger();
    ledger.noteToolCall({ id: "c1", name: "shell", args: { command: "echo $((110 + 93))" } });
    ledger.noteToolResult({ id: "c1", name: "shell", ok: true, content: "203" });
    expect(ledger.snapshot().computeObserved).toBe(true);
  });

  it("honours No tools and trivial binary arithmetic while keeping dataset aggregation gated", () => {
    expect(deterministicSynthesisCapacityRequired("Compute the sum of 110 and 93. Return just the digits. No tools.")).toBe(false);
    expect(deterministicSynthesisCapacityRequired("Compute the sum of 110 and 93.")).toBe(false);
    expect(deterministicSynthesisCapacityRequired("What is the average response time in metrics.log?")).toBe(true);
  });
});

describe("TUI friction fixes (heredoc outline, shell tracking, MCP session grants, stop help, table width & plain)", () => {
  it("lists every heredoc file and flags trailing command execution", () => {
    const script = [
      "cat << 'EOF' > run.sh",
      "#!/bin/sh",
      "python3 todo.py",
      "EOF",
      "cat << 'EOF' > test.sh",
      "#!/bin/sh",
      "pytest",
      "EOF",
      "cat << 'EOF' > todo.py",
      "print('ok')",
      "EOF",
      "cat << 'EOF' > test_todo.py",
      "assert True",
      "EOF",
      "ls -l && ./test.sh"
    ].join("\n");
    const outline = summarizeShellHeredocs(script);
    expect(outline).toContain("heredoc writes 4 files:");
    expect(outline).toContain("run.sh");
    expect(outline).toContain("test.sh");
    expect(outline).toContain("todo.py");
    expect(outline).toContain("test_todo.py");
    expect(outline).toContain("also runs commands: ls -l && ./test.sh");
  });

  it("tracks files written by shell heredocs/redirects in extractChangedFilesFromToolResults", () => {
    const cmd = "cat << 'EOF' > todo.py\nprint(1)\nEOF\necho ok > out.txt\n";
    expect(extractShellWrittenPaths(cmd)).toEqual(["todo.py", "out.txt"]);
    const changed = extractChangedFilesFromToolResults(
      [{ id: "1", name: "shell", ok: true, content: { command: cmd, exitCode: 0 } }],
      "/tmp/work"
    );
    expect(changed).toEqual(["out.txt", "todo.py"]);
  });

  it("honours session grants on repeated MCP tool calls and exposes full args when clipped", async () => {
    const confirmCalls: Array<{ command: string; detail?: string }> = [];
    const approve = makeChatApproveTool(
      {
        confirm: async (req) => {
          confirmCalls.push({ command: req.command, ...(req.detail !== undefined ? { detail: req.detail } : {}) });
          req.onApprovalScope?.("session");
          return true;
        }
      },
      true,
      new NoopSandbox() as never,
      false,
      () => [],
      undefined,
      undefined,
      undefined,
      undefined,
      () => false // reduced folder
    );
    const req: ToolApprovalRequest = {
      id: "apr-1",
      callId: "call-1",
      reason: "mcp tool approval",
      toolName: "mcp__inventory__get_stock",
      arguments: {
        skus: Array.from({ length: 20 }, (_, i) => `SKU-${String(i + 1).padStart(3, "0")}`)
      }
    };
    const first = await approve(req);
    const second = await approve(req);
    expect(first.approved).toBe(true);
    expect(second.approved).toBe(true);
    expect(confirmCalls).toHaveLength(1);
    expect(confirmCalls[0]?.detail).toContain("SKU-020");
  });

  it("documents /stop queue return in /queue and /stop help entries", () => {
    const queueHelp = CHAT_COMMAND_PALETTE.find(([name]) => name === "/queue")?.[1] ?? "";
    const stopHelp = CHAT_COMMAND_PALETTE.find(([name]) => name === "/stop")?.[1] ?? "";
    expect(queueHelp).toContain("composer");
    expect(stopHelp).toContain("composer");
  });

  it("fits Markdown tables inside columns - BODY_INDENT and renders raw Markdown in plain mode", () => {
    const table = [
      "| Service | Region | Latency | Status |",
      "| --- | --- | --- | --- |",
      "| auth-api | us-east-1 | 12ms | healthy |",
      "| billing-worker | eu-west-1 | 44ms | degraded |"
    ].join("\n");

    for (const width of [124, 72]) {
      const { lastFrame, unmount } = render(
        React.createElement(MessageLine, {
          theme: defaultTuiTheme,
          columns: width,
          message: { id: `m-${width}`, role: "assistant", text: table }
        })
      );
      const lines = (lastFrame() ?? "").split("\n");
      for (const line of lines) {
        expect(line.length).toBeLessThanOrEqual(width);
      }
      unmount();
    }

    const { lastFrame: plainFrame, unmount: unmountPlain } = render(
      React.createElement(MessageLine, {
        theme: defaultTuiTheme,
        columns: 124,
        plain: true,
        message: { id: "m-plain", role: "assistant", text: table }
      })
    );
    const plainText = plainFrame() ?? "";
    expect(plainText).toContain("| Service | Region | Latency | Status |");
    expect(plainText).not.toContain("┌");
    unmountPlain();
  });
});

describe("TrajectDB 127.0.0.1:8090 loopback probe opt-out and documentation", () => {
  it("does not probe 127.0.0.1:8090 when OMEGA_TRAJECTDB_AUTODETECT=0 or OMEGA_OFFLINE=1", async () => {
    const dir = makeTempDir("omega-traj-optout-");
    for (const env of [{ OMEGA_TRAJECTDB_AUTODETECT: "0" }, { OMEGA_OFFLINE: "1" }]) {
      const healthProbe = vi.fn(async () => ({ ok: true }));
      const bridge = createTrajectDbBridge({
        workspaceRoot: dir,
        env,
        transport: {
          health: healthProbe,
          ingest: async () => ({ ok: true }),
          query: async () => []
        } as never
      });
      await bridge.warmupAutoDetect();
      expect(healthProbe).not.toHaveBeenCalled();
    }

    const doc = readFileSync(new URL("../../../../docs/public-docs/reference/cli/chat.md", import.meta.url), "utf8");
    expect(doc).toContain("127.0.0.1:8090");
    expect(doc).toContain("OMEGA_TRAJECTDB_AUTODETECT=0");
  });
});
