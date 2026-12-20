import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { convertClaudeCodeHooks, hooksCommand } from "./hooks-command.js";

const tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function tempProject(): string {
  const dir = mkdtempSync(path.join(tmpdir(), "omega-hooks-import-"));
  tempDirs.push(dir);
  return dir;
}

describe("Claude Code hook import", () => {
  it("converts command hooks and reports unsupported events without running commands", () => {
    const preview = convertClaudeCodeHooks({
      hooks: {
        PreToolUse: [{ matcher: "Bash", hooks: [{ type: "command", command: "./check.sh" }] }],
        SessionStart: [{ hooks: [{ type: "command", command: "./start.sh" }] }]
      }
    });

    expect(preview.commands).toEqual(["PreToolUse matcher=\"Bash\": ./check.sh"]);
    expect(preview.config.hooks.PreToolUse).toEqual([
      { matcher: "Bash", type: "command", command: "./check.sh" }
    ]);
    expect(preview.unsupported).toEqual(["SessionStart: event is not supported by Omega"]);
  });

  it("prints exact commands before trusting and writes .omega/hooks.json only after approval", async () => {
    const project = tempProject();
    const settings = path.join(project, ".claude", "settings.json");
    mkdirSync(path.dirname(settings), { recursive: true });
    writeFileSync(settings, JSON.stringify({
      hooks: {
        PreToolUse: [{ matcher: "Bash", hooks: [{ type: "command", command: "printf 'exact'" }] }]
      }
    }), "utf8");
    const output: string[] = [];
    let question = "";
    const exitCode = await hooksCommand(["import", ".claude/settings.json"], {
      cwd: project,
      stdout: (text) => output.push(text),
      confirm: async (prompt) => { question = prompt; return true; },
      isTty: true
    });

    expect(exitCode).toBe(0);
    expect(output.join("")).toContain("printf 'exact'");
    expect(question).toContain("Trust these exact commands");
    const imported = JSON.parse(readFileSync(path.join(project, ".omega", "hooks.json"), "utf8")) as {
      hooks: { PreToolUse: Array<{ command: string }> };
    };
    expect(imported.hooks.PreToolUse[0]?.command).toBe("printf 'exact'");
  });

  it("does not write the target when the operator declines", async () => {
    const project = tempProject();
    const settings = path.join(project, "settings.json");
    writeFileSync(settings, JSON.stringify({ hooks: { Stop: [{ command: "echo stop" }] } }), "utf8");
    const output: string[] = [];
    const exitCode = await hooksCommand(["import", "settings.json"], {
      cwd: project,
      stdout: (text) => output.push(text),
      confirm: async () => false,
      isTty: true
    });

    expect(exitCode).toBe(1);
    expect(output.join("")).toContain("Import cancelled");
    expect(existsSync(path.join(project, ".omega", "hooks.json"))).toBe(false);
  });
});
