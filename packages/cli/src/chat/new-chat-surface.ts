import { slashToken, type ChatSlashCommand } from "../chat-slash-registry.js";
import {
  formatChatResetOutcomeLines,
  chatResetOutcomeJson,
  type NewChatResetTarget
} from "./new-chat-reset-copy.js";
import type { ChatCommandIo } from "./types.js";
import type { ChatPlanAdoptionResult } from "./plan-file.js";
import { writeOut } from "./utils.js";
import {
  buildWorkflowCockpitSummary,
  formatWorkflowCockpitSummary,
  type ChatWorkflowCockpitSummary
} from "./workflow-cockpit-summary.js";
import type { ChatWorkflowTurnReceipt } from "./workflow-turn-receipt.js";

const NEW_CHAT_PROTOCOL = "omega-chat-new/v0";

export interface NewChatSlashCommandInput {
  readonly io: ChatCommandIo;
  readonly json: boolean;
  /** Returns where the reset landed (OMEGA-QA-044) so the receipt can describe the real outcome. */
  readonly resetChat: () => Promise<NewChatResetTarget | void>;
  /** Optional plan adoption performed after the reset creates/binds the fresh session. */
  readonly adoptPlan?: (sourceSessionId: string) => Promise<ChatPlanAdoptionResult> | ChatPlanAdoptionResult;
  readonly refreshPlanContext?: () => Promise<void> | void;
  readonly getLastWorkflowReceipt?: () => ChatWorkflowTurnReceipt | undefined;
}

export function createNewChatSlashCommand<Ctx>(input: NewChatSlashCommandInput): ChatSlashCommand<Ctx> {
  return {
    name: "/new",
    aliases: ["/reset"],
    summary: "start a fresh in-session conversation (memory stays)",
    source: "builtin",
    match: (line) => ["/new", "/reset"].includes(slashToken(line)),
    run: async (line) => {
      const parsed = parseJsonOnlyNewChatArgs(line, input.json);
      if (!parsed.ok) {
        writeOut(input.io, formatNewChatArgumentError(line, parsed.token, parsed.args, parsed.json));
        return;
      }
      const workflowReceipt = input.getLastWorkflowReceipt?.();
      const workflow = workflowReceipt !== undefined
        ? buildWorkflowCockpitSummary(workflowReceipt)
        : undefined;
      const reset = (await input.resetChat()) ?? undefined;
      const adopted = parsed.planSessionId !== undefined && input.adoptPlan !== undefined
        ? await input.adoptPlan(parsed.planSessionId)
        : undefined;
      if (adopted?.ok === true) await input.refreshPlanContext?.();
      writeOut(input.io, formatNewChatReceipt(parsed.json, workflow, reset, adopted));
    }
  };
}

function formatNewChatReceipt(
  json: boolean,
  workflow?: ChatWorkflowCockpitSummary,
  reset?: NewChatResetTarget,
  adopted?: ChatPlanAdoptionResult
): string {
  if (json) {
    return `${JSON.stringify({
      new: {
        protocol: NEW_CHAT_PROTOCOL,
        historyCleared: true,
        memoryPreserved: true,
        transcriptReset: true,
        modelTurn: false,
        ...chatResetOutcomeJson(reset),
        ...(adopted !== undefined ? { plan: adopted } : {}),
        ...(workflow !== undefined ? { workflow, workflowCleared: true } : {})
      }
    })}\n`;
  }
  return [
    "",
    ...formatChatResetOutcomeLines("New chat context started.", reset),
    ...(adopted !== undefined ? [adopted.ok ? `  Adopted saved plan from session ${adopted.sourceSessionId}.` : `  Could not adopt saved plan: ${adopted.reason ?? "unknown error"}.`] : []),
    ...(workflow !== undefined
      ? [
        `  Prior workflow: ${formatWorkflowCockpitSummary(workflow)}`,
        "  Workflow receipt cleared for new chat context."
      ]
      : []),
    ""
  ].join("\n");
}

function parseJsonOnlyNewChatArgs(
  line: string,
  globalJson: boolean
): { readonly ok: true; readonly json: boolean; readonly planSessionId?: string } | { readonly ok: false; readonly json: boolean; readonly token: string; readonly args: string } {
  const args = line.trim().split(/\s+/).slice(1);
  const json = globalJson || args.includes("--json");
  const body = args.filter((arg) => arg !== "--json");
  if (body.length === 0) {
    return { ok: true, json };
  }
  if (body.length === 2 && body[0] === "--adopt-plan" && body[1]!.length > 0) {
    return { ok: true, json, planSessionId: body[1]! };
  }
  const extras = args.filter((arg) => arg !== "--json");
  if (extras.length === 0) {
    return { ok: true, json };
  }
  return {
    ok: false,
    json,
    token: slashToken(line) || "/new",
    args: args.join(" ")
  };
}

function formatNewChatArgumentError(line: string, token: string, args: string, json: boolean): string {
  const helpToken = token.slice(1);
  const error = {
    protocol: "omega-chat-command-error/v0",
    input: line.trim(),
    token,
    reason: "unexpected-arguments",
    args,
    valid: ["--json", "--adopt-plan <session-id>"],
    examples: ["/new --json", "/new --adopt-plan chat-123 --json", "/reset --json"]
  };
  if (json) {
    return `${JSON.stringify({ commandError: error })}\n`;
  }
  return [
    "",
    `  Command not run: ${token} accepts --json or --adopt-plan <session-id>.`,
    `  Extra arguments: ${args}`,
    `  Try: ${token} --json`,
    `  Adopt a saved plan: ${token} --adopt-plan <session-id> --json`,
    `  Search: /help ${helpToken}`,
    ""
  ].join("\n");
}
