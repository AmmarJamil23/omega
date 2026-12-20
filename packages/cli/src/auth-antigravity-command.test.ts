import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { OmegaConnectStore } from "./connect/store.js";
import { authCommand, loginCommand, type AuthCommandIo } from "./auth-command.js";
import { RedactedSecret } from "./connect/redacted-secret.js";

function io(
  store: OmegaConnectStore,
  output: string[],
  extra: Partial<AuthCommandIo> = {},
): AuthCommandIo {
  return {
    stdout: { write: (value) => (output.push(value), true) },
    stderr: { write: (value) => (output.push(value), true) },
    env: {},
    isTty: true,
    store,
    ...extra,
  };
}

describe("Google Antigravity auth command", () => {
  let home: string;
  beforeEach(() => {
    home = mkdtempSync(path.join(tmpdir(), "omega-antigravity-auth-"));
  });
  afterEach(() => {
    rmSync(home, { recursive: true, force: true });
  });

  it("runs omega auth login --antigravity --oauth and persists only an agy-owned marker", async () => {
    const output: string[] = [];
    const store = new OmegaConnectStore({ dir: home });
    const status = {
      installed: true,
      binaryPath: "/opt/agy",
      loggedIn: true,
      models: ["gemini-3.8-flash"],
    } as const;
    const code = await authCommand(
      ["login", "--antigravity", "--oauth"],
      io(store, output, {
        locateAntigravity: () => ({ ok: true, path: "/opt/agy" }),
        probeAntigravityAuth: async () => status,
      }),
    );
    expect(code).toBe(0);
    const credential = (await store.load()).credentials.antigravity;
    expect(credential?.authMode).toBe("apiKey");
    expect(credential?.secret.reveal()).toBe("agy-managed");
    expect(credential?.meta).toEqual({ authOwner: "agy" });
    expect(output.join(" ")).toContain("official agy CLI");
  });

  it("wires the TUI-facing login alias through omega login", async () => {
    const output: string[] = [];
    const store = new OmegaConnectStore({ dir: home });
    const code = await loginCommand(
      ["antigravity", "--oauth"],
      io(store, output, {
        locateAntigravity: () => ({ ok: true, path: "/opt/agy" }),
        probeAntigravityAuth: async () => ({
          installed: true,
          binaryPath: "/opt/agy",
          loggedIn: true,
          models: ["gemini-3.8-flash"],
        }),
      }),
    );
    expect(code).toBe(0);
    expect((await store.load()).credentials.antigravity?.secret.reveal()).toBe("agy-managed");
  });

  it("shows the provider in auth status without reading or showing a token", async () => {
    const output: string[] = [];
    const store = new OmegaConnectStore({ dir: home });
    await store.setCredential({
      vendor: "antigravity",
      authMode: "apiKey",
      secret: new RedactedSecret("agy-managed", "agy"),
      source: "login",
      meta: { authOwner: "agy" },
    });
    await authCommand(
      ["status"],
      io(store, output, {
        locateAntigravity: () => ({ ok: true, path: "/opt/agy" }),
        probeAntigravityAuth: async () => ({
          installed: true,
          binaryPath: "/opt/agy",
          loggedIn: true,
          models: ["gemini-3.8-flash"],
        }),
      }),
    );
    expect(output.join(" ")).toContain("antigravity");
    expect(output.join(" ")).not.toContain("agy-managed");
  });
});
