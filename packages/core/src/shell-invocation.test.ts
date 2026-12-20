import { describe, expect, it } from "vitest";
import {
  resolveShellForSandbox,
  resolveSupportedShell,
  shellInvocationArgv,
} from "./shell-invocation.js";

describe("resolveSupportedShell", () => {
  it("uses ComSpec with cmd's explicit command-line flags on Windows", () => {
    const shell = resolveSupportedShell("win32", { ComSpec: "C:\\Windows\\System32\\cmd.exe" });
    expect(shell).toEqual({
      command: "C:\\Windows\\System32\\cmd.exe",
      args: ["/d", "/s", "/c"],
      description: "C:\\Windows\\System32\\cmd.exe /d /s /c",
    });
    expect(shellInvocationArgv("echo hello", "win32", { ComSpec: "cmd.exe" })).toEqual([
      "cmd.exe",
      "/d",
      "/s",
      "/c",
      "echo hello",
    ]);
  });

  it("falls back to cmd.exe when Windows has no ComSpec", () => {
    expect(resolveSupportedShell("win32", {})).toMatchObject({
      command: "cmd.exe",
      args: ["/d", "/s", "/c"],
    });
  });

  it("does not trust a ComSpec that names another interpreter", () => {
    expect(
      resolveSupportedShell("win32", {
        ComSpec: "C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe",
      }),
    ).toMatchObject({
      command: "cmd.exe",
      args: ["/d", "/s", "/c"],
    });
    expect(
      resolveSupportedShell("win32", {
        ComSpec: "powershell.exe",
        COMSPEC: "C:\\Windows\\System32\\cmd.exe",
      }).command,
    ).toBe("C:\\Windows\\System32\\cmd.exe");
  });

  it("keeps bash login and non-login modes on POSIX hosts", () => {
    expect(resolveSupportedShell("darwin", {}, true)).toMatchObject({
      command: "bash",
      args: ["-lc"],
    });
    expect(resolveSupportedShell("linux", {}, false)).toMatchObject({
      command: "bash",
      args: ["-c"],
    });
  });

  it("keeps command text beginning with a switch intact", () => {
    expect(shellInvocationArgv("/d /c rm -rf notes.txt", "win32", { ComSpec: "cmd.exe" })).toEqual([
      "cmd.exe",
      "/d",
      "/s",
      "/c",
      "/d /c rm -rf notes.txt",
    ]);
  });

  it("uses cmd only for a local Windows sandbox", () => {
    expect(
      resolveShellForSandbox({ mode: "local" }, { ComSpec: "cmd.exe" }, true, "win32"),
    ).toMatchObject({
      command: "cmd.exe",
      args: ["/d", "/s", "/c"],
    });
    expect(
      resolveShellForSandbox({ mode: "docker" }, { ComSpec: "cmd.exe" }, true, "win32"),
    ).toMatchObject({
      command: "bash",
      args: ["-lc"],
    });
    expect(
      resolveShellForSandbox(
        { mode: "local", shellPlatform: "linux" },
        { ComSpec: "cmd.exe" },
        true,
        "win32",
      ),
    ).toMatchObject({
      command: "bash",
      args: ["-lc"],
    });
  });
});
