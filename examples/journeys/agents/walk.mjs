#!/usr/bin/env node
// The browser half of the agents journey (walk.sh runs it). Headless Chromium through Playwright.
//
//   node walk.mjs serve  <studio url> <token file> <shots dir>   the page omega serve printed: key card, agent, one message
//   node walk.mjs deployed <studio url> <token file> <shots dir> the page a local deploy printed: key card, agent
//   node walk.mjs dev-deploy <dev link> <shots dir>               omega dev's Studio: the Deploy button, confirmed
//
// Each step takes a screenshot into <shots dir> and prints one `step <name>: ok` line, or exits 1 naming the step.
// The Playwright module is OMEGA_WALK_PLAYWRIGHT (a path to its index.mjs), else the `playwright` package.
import { readFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

const MESSAGE = "Where is my order 42?";
const REPLY = "Scripted reply from the local fake model. You said: Where is my order 42?";
const SERVE_CARD = "Studio needs the server token.";

import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";

async function loadPlaywright() {
  const explicit = process.env.OMEGA_WALK_PLAYWRIGHT;
  if (explicit) return import(pathToFileURL(explicit).href);
  try {
    return await import("playwright");
  } catch {
    const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
    const candidates = [
      path.join(repoRoot, "packages", "studio-ui", "node_modules", "playwright", "index.mjs"),
      path.join(repoRoot, "packages", "browser-tools-provider", "node_modules", "playwright", "index.mjs"),
      path.join(repoRoot, "node_modules", "playwright", "index.mjs")
    ];
    for (const candidate of candidates) {
      if (existsSync(candidate)) return import(pathToFileURL(candidate).href);
    }
    throw new Error(
      "Playwright could not be loaded. Install Playwright (`pnpm install` and `pnpm --filter @omega/browser-tools-provider exec playwright install --with-deps chromium`) or set OMEGA_WALK_PLAYWRIGHT=<path/to/playwright/index.mjs>."
    );
  }
}

const { chromium } = await loadPlaywright();
const [mode, url, ...rest] = process.argv.slice(2);
if (!["serve", "deployed", "dev-deploy"].includes(mode ?? "") || !url) {
  process.stderr.write("usage: node walk.mjs serve|deployed <studio url> <token file> <shots dir> | dev-deploy <dev link> <shots dir>\n");
  process.exit(2);
}
const shots = mode === "dev-deploy" ? rest[0] : rest[1];

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
let current = "open";
async function step(name, run) {
  current = name;
  await run();
  await page.screenshot({ path: path.join(shots, `${mode}-${name}.png`) });
  process.stdout.write(`step ${mode}-${name}: ok\n`);
}

try {
  if (mode === "serve" || mode === "deployed") {
    const token = readFileSync(rest[0], "utf8").trim();
    await step("open", async () => {
      await page.goto(url);
      await page.getByText(SERVE_CARD).waitFor({ timeout: 20_000 });
      const said = await page.locator("body").innerText();
      if (said.includes("omega dev")) throw new Error(`the key card names omega dev: ${said}`);
    });
    await step("key", async () => {
      await page.getByTestId("gate-key").fill(token);
      await page.getByTestId("gate-primary").click();
      await page.getByText("Support", { exact: true }).first().waitFor({ timeout: 20_000 });
    });
    if (mode === "serve") {
      await step("message", async () => {
        await page.getByPlaceholder(/^Message Support/).fill(MESSAGE);
        await page.keyboard.press("Enter");
        await page.getByText(REPLY).waitFor({ timeout: 60_000 });
      });
    }
  } else {
    await step("open", async () => {
      await page.goto(url);
      await page.getByText("Support", { exact: true }).first().waitFor({ timeout: 20_000 });
    });
    await step("deploy-panel", async () => {
      await page.getByRole("button", { name: "Deploy", exact: true }).click();
      await page.getByText("Ready to deploy.").waitFor({ timeout: 20_000 });
    });
    await step("deploy-result", async () => {
      await page.getByRole("button", { name: /^Deploy .+/ }).click();
      await page.getByText(/The deployment did not finish|Deployed\./).waitFor({ timeout: 900_000 });
      process.stdout.write(`studio deploy panel: ${(await page.locator(".sheet-backdrop").innerText()).replace(/\s+/g, " ").trim()}\n`);
    });
  }
} catch (error) {
  await page.screenshot({ path: path.join(shots, `${mode}-${current}-failed.png`) }).catch(() => undefined);
  process.stderr.write(`step ${mode}-${current}: FAILED: ${error instanceof Error ? error.message : String(error)}\n`);
  process.stderr.write(`page text: ${(await page.locator("body").innerText().catch(() => "")).slice(0, 1500)}\n`);
  await browser.close();
  process.exit(1);
}
await browser.close();
