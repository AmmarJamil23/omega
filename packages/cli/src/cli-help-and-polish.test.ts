import { describe, expect, it } from "vitest";
import { MEMORY_BLOCK_DELETE_USAGE } from "./memory-block-delete-usage.js";
import { WORKFLOW_COMMANDS } from "./family-inventories/workflow.js";
import { PERSONAL_COMMANDS } from "./family-inventories/personal.js";
import { FRAMEWORK_BUNDLE_USAGE } from "./family-inventories/framework.js";
import { PROMPT_COMMANDS } from "./family-inventories/prompt.js";
import { learnCommand } from "./learn-command.js";
import { CHAT_RETIRED_COMMANDS } from "./chat/command-retirement.js";

describe("CLI help flags, learn -h, and /image attachment guidance", () => {
  it("lists documented flags in framework, workflow, prompt, personal, and memory block delete usage", () => {
    expect(FRAMEWORK_BUNDLE_USAGE).toContain("--name");
    expect(FRAMEWORK_BUNDLE_USAGE).toContain("--version");
    expect(FRAMEWORK_BUNDLE_USAGE).toContain("--case-id");
    expect(FRAMEWORK_BUNDLE_USAGE).toContain("--case-input");
    expect(FRAMEWORK_BUNDLE_USAGE).toContain("--expected-output-contains");

    const wfEval = WORKFLOW_COMMANDS.lines.find((l) => l.usage.startsWith("omega workflow eval "));
    expect(wfEval?.usage).toContain("--provider");
    expect(wfEval?.usage).toContain("--provider-id");

    const promptVer = PROMPT_COMMANDS.lines.find((l) => l.usage.startsWith("omega prompt version "));
    expect(promptVer?.usage).toContain("--prompt-id");
    expect(promptVer?.usage).toContain("--model");

    const personalHealth = PERSONAL_COMMANDS.lines.find((l) => l.usage.startsWith("omega personal health "));
    expect(personalHealth?.usage).toContain("--fail-on-degraded");

    expect(MEMORY_BLOCK_DELETE_USAGE).toContain("--store");
  });

  it("accepts -h in omega learn and exits 0", async () => {
    let out = "";
    const code = await learnCommand(["-h"], { stdout: { write: (s: string) => { out += s; return true; } } as NodeJS.WriteStream });
    expect(code).toBe(0);
    expect(out).toContain("omega learn");
  });

  it("points /image guidance to @<path> and Ctrl+V instead of /add", () => {
    expect(CHAT_RETIRED_COMMANDS["/image"]).toContain("@<path>");
    expect(CHAT_RETIRED_COMMANDS["/image"]).not.toContain("/add <path>");
  });
});
