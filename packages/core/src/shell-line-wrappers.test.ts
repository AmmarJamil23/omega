import { describe, expect, it } from "vitest";
import { scanShellInvocation } from "./shell-line-wrappers.js";

describe("shell invocation scanning", () => {
  it("keeps slash-prefixed POSIX script operands as script files", () => {
    expect(scanShellInvocation(["/c", "script.sh"], 0, "bash")).toEqual({
      script: 0,
      stdin: false,
      uncertain: false,
    });
  });

  it("parses cmd switches before its command string", () => {
    expect(scanShellInvocation(["/d", "/s", "/T:0A", "/c", "echo hi"], 0, "cmd.exe")).toEqual({
      command: 4,
      stdin: false,
      uncertain: false,
    });
  });

  it("marks an unknown cmd switch uncertain instead of skipping to a command", () => {
    expect(scanShellInvocation(["/unknown", "/c", "echo hi"], 0, "cmd.exe")).toEqual({
      stdin: false,
      uncertain: true,
    });
  });
});
