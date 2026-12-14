import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { BROWSER_INSTALL_COMMAND, BROWSER_PLAYWRIGHT_VERSION, checkBrowser } from "./checks.js";
import { probeBrowserTools } from "./doctor-command.js";

const repoFile = (rel: string) => readFileSync(new URL(`../../../../${rel}`, import.meta.url), "utf8");

describe("browser tools readiness (OME-2602)", () => {
  it("pins the Playwright version the browser tools are built against", () => {
    const pkg = JSON.parse(repoFile("packages/browser-tools-provider/package.json")) as { dependencies: Record<string, string> };
    expect(BROWSER_PLAYWRIGHT_VERSION).toBe(pkg.dependencies["playwright"]);
    expect(BROWSER_INSTALL_COMMAND).toBe(`npx -y playwright@${BROWSER_PLAYWRIGHT_VERSION} install chromium`);
  });

  it("the published CLI installs playwright (optional dependency, not an optional peer)", () => {
    const bundle = repoFile("packages/cli/scripts/bundle.mjs");
    expect(bundle).toContain("optionalDependencies: { playwright: browserToolsPlaywright }");
    expect(bundle).not.toMatch(/peerDependencies:\s*\{\s*playwright/);
  });

  it("reports ready with playwright and its Chromium", () => {
    const row = checkBrowser({ playwrightVersion: "1.60.0", chromiumExecutable: "/home/u/.cache/ms-playwright/chromium-1/chrome" });
    expect(row).toMatchObject({ id: "browser", group: "core", status: "ok" });
    expect(row.measured).toMatch(/^ready: .*ms-playwright/);
  });

  it("names the pinned install command when Chromium is missing", () => {
    const row = checkBrowser({ playwrightVersion: "1.60.0" });
    expect(row.measured).toMatch(/^not ready: /);
    expect(row.measured).toContain(BROWSER_INSTALL_COMMAND);
  });

  it("says the package is missing when it is, with the command that installs it", () => {
    const row = checkBrowser({ systemBrowser: "/usr/bin/chromium" });
    expect(row.measured).toContain("playwright package is not installed");
    expect(row.measured).toContain(`npm i -g playwright@${BROWSER_PLAYWRIGHT_VERSION}`);
  });

  it("accepts a system browser when Playwright's Chromium is absent", () => {
    expect(checkBrowser({ playwrightVersion: "1.60.0", systemBrowser: "/usr/bin/chromium" }).measured).toMatch(/^ready: .*\/usr\/bin\/chromium/);
  });

  it("is optional: never a warning, so the doctor's footer and exit code do not change", () => {
    for (const probe of [undefined, {}, { playwrightVersion: "1.60.0" }]) expect(checkBrowser(probe).status).toBe("ok");
  });

  it("probes the package the CLI resolves and whether its Chromium exists", () => {
    const fake = { chromium: { executablePath: () => "/cache/ms-playwright/chromium-1259/chrome" } };
    const resolve = (id: string) => {
      if (id === "playwright") return fake;
      if (id === "playwright/package.json") return { version: "1.60.0" };
      throw new Error(`unexpected ${id}`);
    };
    expect(probeBrowserTools(resolve, (f) => f.startsWith("/cache/"), "linux")).toEqual({
      playwrightVersion: "1.60.0",
      chromiumExecutable: "/cache/ms-playwright/chromium-1259/chrome"
    });
    expect(probeBrowserTools(resolve, () => false, "linux")).toEqual({ playwrightVersion: "1.60.0" });
    const missing = () => { throw Object.assign(new Error("nope"), { code: "MODULE_NOT_FOUND" }); };
    expect(probeBrowserTools(missing, (f) => f === "/usr/bin/chromium", "linux")).toEqual({ systemBrowser: "/usr/bin/chromium" });
  });
});
