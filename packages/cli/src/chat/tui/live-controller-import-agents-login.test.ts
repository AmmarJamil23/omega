import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as foreignReaders from "../../connect/foreign-readers.js";
import { createLiveTuiController } from "./live-controller.js";
import { AUTH_MENU_REUSABLE_LOGINS } from "./auth-menu-offers.js";

// Synthetic isolated homes only. The real Codex reader and Connect store are used, never Keychain.
const roots: string[] = [];
const controllers: ReturnType<typeof createLiveTuiController>[] = [];
afterEach(() => {
  for (const controller of controllers.splice(0)) controller.stop();
  vi.restoreAllMocks(); vi.unstubAllEnvs();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 25 });
});
function machine(saved: "codex" | "gemini" | "copilot") {
  const root = mkdtempSync(path.join(os.tmpdir(), "tui2-login-")); roots.push(root);
  const home = path.join(root, "home"); const omegaHome = path.join(root, "omega"); const workspaceRoot = path.join(root, "ws");
  for (const dir of [home, omegaHome, workspaceRoot]) mkdirSync(dir, { recursive: true });
  if (saved === "codex") {
    mkdirSync(path.join(home, ".codex"));
    writeFileSync(path.join(home, ".codex", "auth.json"), JSON.stringify({ OPENAI_API_KEY: "synthetic-codex-fixture-value" }));
  } else if (saved === "gemini") {
    mkdirSync(path.join(home, ".gemini"));
    writeFileSync(path.join(home, ".gemini", "oauth_creds.json"), JSON.stringify({ fixture: true }));
  } else {
    mkdirSync(path.join(home, ".config", "github-copilot"), { recursive: true });
    writeFileSync(path.join(home, ".config", "github-copilot", "apps.json"), JSON.stringify({
      "github.com:Iv1.b507a08c87ecfe98": { oauth_token: "synthetic-copilot-fixture-value" }
    }));
  }
  vi.stubEnv("HOME", home); vi.stubEnv("CODEX_HOME", path.join(home, ".codex"));
  const controller = createLiveTuiController({ args: ["--model", "echo"], workspaceRoot,
    io: { env: { HOME: home, OMEGA_HOME: omegaHome, OMEGA_BRAIN_DIR: path.join(root, "brain") } } });
  controllers.push(controller); return { controller, omegaHome };
}
function storedVendors(home: string): string[] {
  const file = path.join(home, "connect.json");
  return existsSync(file) ? Object.keys((JSON.parse(readFileSync(file, "utf8")) as { credentials?: Record<string, unknown> }).credentials ?? {}) : [];
}

describe("real controller: import guidance and allowed reuse", () => {
  it("Codex scan names the unchanged shell route, not a nonexistent menu row", async () => {
    const { controller } = machine("codex");
    const text = (await controller.importLocalAgents!(undefined)).text;
    const line = text.split("\n").find((row) => row.includes("Codex"));
    expect(line).toContain("/login does not reuse it");
    expect(line).toContain("omega auth login --openai --reuse imports it");
    expect(text).toContain("pick a model via /model.");
    expect(text).not.toMatch(/reuse via \/login|Reuse existing login/);
  });
  it("Gemini scan stays explicit that its Google login is not imported", async () => {
    const { controller } = machine("gemini");
    const text = (await controller.importLocalAgents!(undefined)).text;
    expect(text).toContain("its Google login is not imported");
    expect(text).toContain("set GEMINI_API_KEY");
    expect(text).not.toMatch(/reuse via \/login|\/login reuses/);
  });
  it("the menu's Copilot reuse row reports a miss without writing when no editor login exists", async () => {
    const { controller, omegaHome } = machine("codex");
    const read = vi.spyOn(foreignReaders, "readCopilotAppsCredential");
    expect(AUTH_MENU_REUSABLE_LOGINS).toEqual(["github-copilot"]);
    expect((await controller.loginReuse!(AUTH_MENU_REUSABLE_LOGINS)).ok).toBe(false);
    expect(read).toHaveBeenCalledOnce(); expect(storedVendors(omegaHome)).toEqual([]);
    expect(existsSync(path.join(omegaHome, "connect.json"))).toBe(false);
  });
  it("control: unrestricted reuse reads and stores that same synthetic Codex login", async () => {
    const { controller, omegaHome } = machine("codex");
    const read = vi.spyOn(foreignReaders, "readCodexCredential");
    expect(await controller.loginReuse!()).toMatchObject({ ok: true, vendor: "openai" });
    expect(read).toHaveBeenCalledOnce(); expect(storedVendors(omegaHome)).toContain("openai");
  });
});

describe("GitHub Copilot editor login reuse", () => {
  it("reads and stores a Copilot editor login from the TUI reuse action", async () => {
    const { controller, omegaHome } = machine("copilot");
    const read = vi.spyOn(foreignReaders, "readCopilotAppsCredential");
    expect(await controller.loginReuse!(["github-copilot"])).toMatchObject({ ok: true, vendor: "github-copilot" });
    expect(read).toHaveBeenCalledOnce();
    expect(storedVendors(omegaHome)).toContain("github-copilot");
  });
});
