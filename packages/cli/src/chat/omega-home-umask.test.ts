import { mkdtempSync, rmSync, statSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { checkLocalDeploySecrets } from "../../../agent-server/src/deploy/local-deploy-secrets.js";
import { ensurePrivateOmegaDir } from "./config.js";
import { fileFirstTouchHintStore } from "./first-touch-hints.js";
import { fileTuiPreferencesStore } from "./tui/preferences.js";
import { fileTuiInputHistoryStore } from "./tui/input-history-store.js";

const dirs: string[] = [];

afterEach(() => {
  while (dirs.length > 0) {
    rmSync(dirs.pop()!, { recursive: true, force: true });
  }
});

describe("private Omega home creation under umask 0002", () => {
  it.skipIf(process.platform === "win32")("creates ~/.omega with mode 0700 under umask 0002 and passes local deploy secret directory checks", () => {
    const root = mkdtempSync(path.join(os.tmpdir(), "omega-home-umask-"));
    dirs.push(root);
    const projectRoot = path.join(root, "project");
    ensurePrivateOmegaDir(projectRoot);
    const previousUmask = process.umask(0o002);
    try {
      const home1 = path.join(root, "home-hints", ".omega");
      const hints = fileFirstTouchHintStore(path.join(home1, "first-touch-hints.json"));
      expect(hints.markFired("welcome")).toBe(true);
      expect(statSync(home1).mode & 0o777).toBe(0o700);
      expect(() => checkLocalDeploySecrets({ projectRoot, prefix: "omega", name: "app", env: { OMEGA_HOME: home1 } })).not.toThrow();

      const home2 = path.join(root, "home-prefs", ".omega");
      const prefs = fileTuiPreferencesStore(path.join(home2, "tui-preferences.json"));
      expect(prefs.save({ showTokens: true })).toBe(true);
      expect(statSync(home2).mode & 0o777).toBe(0o700);
      expect(() => checkLocalDeploySecrets({ projectRoot, prefix: "omega", name: "app", env: { OMEGA_HOME: home2 } })).not.toThrow();

      const home3 = path.join(root, "home-history", ".omega");
      const history = fileTuiInputHistoryStore(path.join(home3, "chat-input-history.jsonl"));
      history.append("hello");
      expect(statSync(home3).mode & 0o777).toBe(0o700);
      expect(() => checkLocalDeploySecrets({ projectRoot, prefix: "omega", name: "app", env: { OMEGA_HOME: home3 } })).not.toThrow();
    } finally {
      process.umask(previousUmask);
    }
  });
});
