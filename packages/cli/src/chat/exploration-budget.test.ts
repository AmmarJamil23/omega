import { describe, expect, it, vi } from "vitest";
import type { ToolDefinition, ToolExecutionContext } from "@omega/core";
import {
  createChatExplorationBudget,
  estimateChatExplorationCalls,
  withChatExplorationBudget,
} from "./exploration-budget.js";

function contextWithBudget(
  budget: ReturnType<typeof createChatExplorationBudget>,
): ToolExecutionContext {
  return { runContext: { explorationBudget: budget } } as ToolExecutionContext;
}

function readTool(execute: ToolDefinition["execute"]): ToolDefinition {
  return { name: "file_read", execute } as ToolDefinition;
}

describe("chat exploration budget", () => {
  it("scales with request size and explicit file targets", () => {
    const short = estimateChatExplorationCalls("fix the bug");
    const targeted = estimateChatExplorationCalls(
      "Inspect packages/cli/src/chat/live.ts and packages/core/src/runtime.ts, then fix the issue. " +
        "x".repeat(360),
    );

    expect(short).toBe(4);
    expect(targeted).toBeGreaterThan(short);
    expect(targeted).toBeLessThanOrEqual(24);
  });

  it("uses the exploration controller to stop an unchanged route before the generic cap", () => {
    const budget = createChatExplorationBudget("read a.ts");

    expect(budget.claim("file_read", { path: "a.ts" }).allowed).toBe(true);
    expect(budget.claim("file_read", { path: "a.ts" }).allowed).toBe(true);
    const stopped = budget.claim("file_read", { path: "a.ts" });

    expect(stopped.allowed).toBe(false);
    expect(stopped.notice).toContain("repeated unchanged reads");
    expect(budget.used).toBe(2);
  });

  it("refuses the next exploration call with a visible budget notice", async () => {
    const execute = vi.fn(() => ({ content: "ok" }));
    const tool = withChatExplorationBudget([readTool(execute)])[0]!;
    const budget = createChatExplorationBudget("tiny");
    const context = contextWithBudget(budget);

    for (let index = 0; index < budget.limit; index += 1) {
      await tool.execute({ path: `file-${index}.ts` }, context);
    }

    await expect(tool.execute({ path: "one-more.ts" }, context)).rejects.toThrow(
      "Exploration budget exhausted",
    );
    expect(execute).toHaveBeenCalledTimes(budget.limit);
  });

  it("does not cap tools when a host does not provide a task budget", async () => {
    const execute = vi.fn(() => ({ content: "ok" }));
    const tool = withChatExplorationBudget([readTool(execute)])[0]!;

    await tool.execute({ path: "a.ts" }, {} as ToolExecutionContext);
    await tool.execute({ path: "a.ts" }, {} as ToolExecutionContext);
    await tool.execute({ path: "a.ts" }, {} as ToolExecutionContext);

    expect(execute).toHaveBeenCalledTimes(3);
  });
});
