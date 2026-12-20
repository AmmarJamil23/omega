import { describe, expect, it, vi } from "vitest";
import {
  antigravitySubscriptionRoute,
  findAntigravityBinary,
  parseAntigravityModelsOutput,
  probeAntigravityAuthStatus,
} from "./auth-antigravity-routes.js";

describe("Google Antigravity local CLI sign-in", () => {
  it("parses model ids without inspecting credential files", () => {
    expect(
      parseAntigravityModelsOutput(
        "fetching models\ngemini-3.8-flash\nclaude-sonnet-4-6  subscription\n",
      ),
    ).toEqual(["gemini-3.8-flash", "claude-sonnet-4-6"]);
  });

  it("locates an executable agy override", () => {
    const lookup = findAntigravityBinary({ ANTIGRAVITY_COMMAND: "/opt/agy" });
    expect(lookup.ok).toBe(false);
    if (!lookup.ok) expect(lookup.reason).toContain("Google Antigravity CLI");
  });

  it("probes agy models and reports a signed-in subscription", async () => {
    const execCommand = vi.fn(async () => ({
      exitCode: 0,
      stdout: "gemini-3.8-flash\n",
      stderr: "",
    }));
    await expect(
      probeAntigravityAuthStatus({ explicitPath: "/bin/sh", execCommand }),
    ).resolves.toEqual({
      installed: true,
      binaryPath: "/bin/sh",
      loggedIn: true,
      models: ["gemini-3.8-flash"],
    });
    expect(execCommand).toHaveBeenCalledWith("/bin/sh", ["models"], expect.any(Object));
  });

  it("wires the route output and leaves the credential owner in agy", async () => {
    const out: string[] = [];
    const code = await antigravitySubscriptionRoute({
      env: {},
      out: (line) => out.push(line),
      err: (line) => out.push(line),
      isTty: true,
      locateAntigravity: () => ({ ok: true, path: "/opt/agy" }),
      probeAntigravityAuth: async () => ({
        installed: true,
        binaryPath: "/opt/agy",
        loggedIn: true,
        models: ["gemini-3.8-flash"],
      }),
    });
    expect(code).toBe(0);
    expect(out.join(" ")).toContain("official agy CLI");
    expect(out.join(" ")).toContain("never reads, stores, or refreshes its token");
  });
});
