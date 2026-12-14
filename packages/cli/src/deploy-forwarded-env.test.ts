import { execFileSync } from "node:child_process";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { forwardedEnvLines } from "./deploy-agents-output.js";

describe("deploy forwarded env summary and Python bridge error redaction", () => {
  it("lists all declared --env and --secret names sorted without values", () => {
    const lines = forwardedEnvLines(
      { FOO_SETTING: "bar", CUSTOM_FLAG: "secret-val-123" },
      ["OPENROUTER_API_KEY", "QA_PLAIN_SECRET", "FOO_SETTING"]
    );
    expect(lines).toEqual(["  Forwarded env   CUSTOM_FLAG, FOO_SETTING, OPENROUTER_API_KEY, QA_PLAIN_SECRET"]);
    expect(lines.join("\n")).not.toContain("bar");
    expect(lines.join("\n")).not.toContain("secret-val-123");
  });

  it("returns empty lines when no env or secret names are declared", () => {
    expect(forwardedEnvLines(undefined, undefined)).toEqual([]);
    expect(forwardedEnvLines({}, [])).toEqual([]);
  });

  it("surfaces exception class and masks secret values in Python LangGraph adapter errors", () => {
    const bridgeRoot = path.resolve(process.cwd(), "../../sdks/python");
    const script = [
      "import os, sys",
      `sys.path.insert(0, ${JSON.stringify(bridgeRoot)})`,
      "from omega_bridge.adapters.langgraph import _format_langgraph_error",
      "os.environ['OPENROUTER_API_KEY'] = 'sk-or-secret-value-987654321'",
      "msg = _format_langgraph_error(ValueError('custom boom sk-or-secret-value-987654321'))",
      "assert 'ValueError' in msg, msg",
      "assert 'custom boom' in msg, msg",
      "assert 'sk-or-secret-value-987654321' not in msg, msg",
      "assert '[REDACTED]' in msg, msg",
      "print(msg)"
    ].join("\n");
    const out = execFileSync("python3", ["-c", script], { encoding: "utf8" }).trim();
    expect(out).toContain("ValueError");
    expect(out).toContain("[REDACTED]");
    expect(out).not.toContain("sk-or-secret-value-987654321");
  });
});
