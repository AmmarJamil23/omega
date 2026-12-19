// Inside an agent: the header's Deploy menu and the agent's tool calls drawn on the map, end to end in Chromium against the BUILT
// `omega dev` on the Studio fixture project (keyless function models, deterministic; nothing is deployed).
//   1. At 1440 inside support-tools the header has one Deploy menu where Home's Deploy and Schedules were (they stay out of the
//      row); it opens its Deployment list, its Deploy opens the Deploy sheet, Escape closes the list and gives focus back, and
//      the whole flow works from the keyboard. At 390 the menu is not drawn (the ☰ menu's Deployment items are the way there).
//   2. A support-tools turn: its agent step (assist) calls write_file, which waits for a person. The map draws the call under the
//      assist card (Waiting for you), and once approved, Done; the card's name and the outline say it. Selecting the tool card
//      opens assist's step on its Calls. The graph document is unchanged (one card per declared node). Light and dark shots.
//   3. The agent entry `support` (an agent's own Graph: Input, the agent, Output): "Where is order 42?" calls lookup_order,
//      drawn under the agent card and opening its Calls. axe finds nothing serious on the menu or the tool cards, light or dark.

import path from "node:path";
import { rm } from "node:fs/promises";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Browser, Page } from "playwright";
import { STUDIO_SELECTORS as S } from "../src/testing/page-objects.js";
import {
  killAllDevServers,
  launchEngine,
  startDev,
  watchedContext,
  workspace,
  type DevServer,
  type WatchedContext,
} from "./harness.js";
import { axeSerious, evidenceDir } from "./u2-support.js";

let ws: Awaited<ReturnType<typeof workspace>>;
let dev: DevServer;
let browser: Browser;

beforeAll(async () => {
  ws = await workspace("header-deploy-menu");
  dev = await startDev(ws.project, {
    ...ws.env,
    OMEGA_STUDIO_FIXTURE_OUT: path.join(ws.dir, "outbox"),
  });
  browser = await launchEngine("chromium", ws.env);
}, 120_000);

afterAll(async () => {
  killAllDevServers();
  await browser?.close();
  if (ws !== undefined) await rm(ws.dir, { recursive: true, force: true });
});

async function open(
  hash: string,
  width = 1440,
  height = 900,
  ready = '[data-testid="story"]',
): Promise<{ watched: WatchedContext; page: Page }> {
  const watched = await watchedContext(browser, { viewport: { width, height } });
  const page = await watched.context.newPage();
  await page.goto(dev.link);
  await page.waitForSelector('[data-testid="studio"][data-gate="ready"]');
  await page.evaluate((target) => {
    window.location.hash = target;
  }, hash);
  await page.waitForSelector(ready);
  return { watched, page };
}

async function finish(watched: WatchedContext): Promise<void> {
  expect(watched.elsewhere, "non-loopback requests").toEqual([]);
  expect(watched.errors, "page errors").toEqual([]);
  await watched.context.close();
}

const shot = (page: Page, name: string) =>
  page.screenshot({ path: path.join(evidenceDir(), `${name}.png`) });

/** axe's serious and critical findings (light and dark) on this change's own controls: the Deploy menu and the map's tool cards. */
async function axeOwn(page: Page): Promise<string[]> {
  return (await axeSerious(page)).filter((finding) => /deploy-menu|map-tool/.test(finding));
}

describe("the Deploy menu inside an agent", () => {
  it("stands in for Deploy and Schedules on a wide screen, opens the Deploy sheet, and works from the keyboard", async () => {
    const { watched, page } = await open("#/e/support-tools");
    const menu = page.locator('[data-testid="header-deploy-menu"]');
    await menu.waitFor();
    expect(await menu.isVisible()).toBe(true);
    expect(await menu.textContent()).toBe("Deploy");
    // Home's own Deploy and Schedules stay mounted out of the row inside an agent.
    expect(await page.locator('[data-testid="header-deploy"]').isVisible()).toBe(false);
    expect(await menu.getAttribute("aria-expanded")).toBe("false");
    for (const scheme of ["light", "dark"] as const) {
      await page.emulateMedia({ colorScheme: scheme });
      await menu.click();
      await page.locator('[data-testid="header-deploy-menu-deployment"]').waitFor();
      await shot(page, `deploy-menu-open-1440-${scheme}`);
      await page.keyboard.press("Escape");
      expect(await menu.getAttribute("aria-expanded")).toBe("false");
      expect(await page.evaluate(() => document.activeElement?.getAttribute("data-testid"))).toBe(
        "header-deploy-menu",
      );
    }
    await page.emulateMedia({ colorScheme: "light" });
    await menu.click();
    await page.locator('[data-testid="header-deploy-menu-deployment"]').waitFor();
    expect(await axeOwn(page), "axe on the open Deploy menu").toEqual([]);
    await page.keyboard.press("Escape");
    // From the keyboard: the focused menu opens on Enter, Tab reaches its Deploy, Enter opens the Deploy sheet.
    await menu.focus();
    await page.keyboard.press("Enter");
    expect(await menu.getAttribute("aria-expanded")).toBe("true");
    const items = await page
      .locator('[data-testid="header-deploy-menu-deployment"] button')
      .allTextContents();
    expect(items[0]).toBe("Deploy");
    await page.keyboard.press("Tab");
    expect(await page.evaluate(() => document.activeElement?.getAttribute("data-testid"))).toBe(
      "header-deploy-menu-deploy",
    );
    await page.keyboard.press("Enter");
    const sheet = page.locator('[role="dialog"]').filter({ hasText: /^Deploy / });
    await sheet.waitFor({ timeout: 30_000 });
    await shot(page, "deploy-menu-sheet-1440-light");
    expect(await menu.getAttribute("aria-expanded")).toBe("false");
    await finish(watched);
  }, 120_000);

  it("is not drawn on Home (Deploy is its own button there) nor on a phone inside an agent (the ☰ menu has it)", async () => {
    const home = await watchedContext(browser, { viewport: { width: 1440, height: 900 } });
    const homePage = await home.context.newPage();
    await homePage.goto(dev.link);
    await homePage.waitForSelector('[data-testid="studio"][data-gate="ready"]');
    await homePage.locator('[data-testid="header-deploy"]').waitFor();
    expect(await homePage.locator('[data-testid="header-deploy-menu"]').count()).toBe(0);
    await finish(home);
    const { watched, page } = await open("#/e/support-tools", 390, 844);
    await page.locator('[data-testid="header-menu"]').waitFor();
    expect(await page.locator('[data-testid="header-deploy-menu"]').isVisible()).toBe(false);
    await page.locator('[data-testid="header-menu"]').click();
    expect(await page.locator('[data-testid="header-menu-deploy"]').isVisible()).toBe(true);
    await shot(page, "deploy-menu-phone-390-light");
    await finish(watched);
  }, 120_000);
});

describe("an agent's tool calls on the map", () => {
  it("draws write_file under the assist card while it waits and once done, and opens assist's calls", async () => {
    const { watched, page } = await open("#/e/support-tools");
    // The declared graph, once the map has drawn it.
    await page.locator('[data-testid="studio-node"]').first().waitFor();
    const declared = await page.locator('[data-testid="studio-node"]').count();
    await page.locator(S.field("/note")).fill("Customer asked for a refund of order A-1001.");
    await page.locator(S.field("/file")).fill("refund-note.txt");
    await page.locator(S.runSubmit).click();
    await page.locator('[data-testid="decision"]').waitFor({ timeout: 30_000 });
    const assist = page.locator('[data-testid="studio-node"][data-node-id="assist"]');
    const tool = assist.locator('[data-testid="map-tool-call"][data-tool="write_file"]');
    await tool.waitFor({ timeout: 30_000 });
    expect(await tool.getAttribute("data-status")).toBe("waiting");
    expect(await tool.textContent()).toContain("Waiting for you");
    await assist.scrollIntoViewIfNeeded();
    await shot(page, "map-tool-call-waiting-1440-light");
    await page.locator('[data-testid="decision-approve"]').click();
    await page.waitForFunction(
      () =>
        document
          .querySelector(
            '[data-testid="studio-node"][data-node-id="assist"] [data-testid="map-tool-call"]',
          )
          ?.getAttribute("data-status") === "succeeded",
      undefined,
      { timeout: 60_000 },
    );
    expect(await tool.textContent()).toContain("Done");
    // The card's name and the outline say the call; no node was added to the graph for it.
    const label = await page
      .locator('.react-flow__node[data-id="assist"]')
      .getAttribute("aria-label");
    expect(label).toContain("called write_file (Done)");
    expect(
      await page
        .locator('[data-testid="outline"] button')
        .filter({ hasText: "called write_file (Done)" })
        .count(),
    ).toBe(1);
    expect(await page.locator('[data-testid="studio-node"]').count()).toBe(declared);
    for (const scheme of ["light", "dark"] as const) {
      await page.emulateMedia({ colorScheme: scheme });
      await page.waitForTimeout(150);
      await shot(page, `map-tool-call-done-1440-${scheme}`);
      await assist.screenshot({
        path: path.join(evidenceDir(), `map-tool-call-card-${scheme}.png`),
      });
    }
    await page.emulateMedia({ colorScheme: "light" });
    expect(await axeOwn(page), "axe on the map's tool cards").toEqual([]);
    // From the keyboard: the tool card is a button; Enter opens assist's step on its Calls.
    await tool.focus();
    await page.keyboard.press("Enter");
    await page.waitForFunction(
      () => /[?&]tab=calls/.test(location.hash) && /[?&]node=assist/.test(location.hash),
      undefined,
      { timeout: 15_000 },
    );
    await page.locator('[data-testid="step-view"][data-node-id="assist"]').waitFor();
    await shot(page, "map-tool-call-opens-calls-1440-light");
    await finish(watched);
  }, 180_000);
  it("on an agent entry's own Graph (Input, the agent, Output), draws lookup_order under the agent card", async () => {
    // An agent entry opens in Chat; its Graph is one toggle away.
    const { watched, page } = await open("#/e/support", 1440, 900, '[data-testid="chat-view"]');
    await page.locator('[data-testid="mode-graph"]').click();
    await page.waitForSelector('[data-testid="agent-graph"]');
    await page.waitForSelector('[data-testid="composer-message"]');
    // The declared graph, once the map has drawn it.
    await page.locator('[data-testid="studio-node"]').first().waitFor();
    const declared = await page.locator('[data-testid="studio-node"]').count();
    await page.locator('[data-testid="composer-message"]').fill("Where is order 42?");
    await page.locator(S.runSubmit).click();
    await page.waitForFunction(
      () => /[?&]run=/.test(location.hash) && /view=graph/.test(location.hash),
      undefined,
      { timeout: 30_000 },
    );
    const tool = page.locator(
      '[data-testid="studio-node"].kind-agent [data-testid="map-tool-call"][data-tool="lookup_order"]',
    );
    await tool.waitFor({ timeout: 60_000 });
    await page.waitForFunction(
      () =>
        document
          .querySelector('[data-testid="map-tool-call"][data-tool="lookup_order"]')
          ?.getAttribute("data-status") === "succeeded",
      undefined,
      { timeout: 60_000 },
    );
    expect(await tool.textContent()).toContain("Done");
    expect(await page.locator('[data-testid="studio-node"]').count()).toBe(declared);
    for (const scheme of ["light", "dark"] as const) {
      await page.emulateMedia({ colorScheme: scheme });
      await page.waitForTimeout(150);
      await shot(page, `agent-entry-graph-tool-call-1440-${scheme}`);
    }
    await page.emulateMedia({ colorScheme: "light" });
    expect(await axeOwn(page), "axe on the agent entry's tool card").toEqual([]);
    await tool.click();
    await page.waitForFunction(() => /[?&]tab=calls/.test(location.hash), undefined, {
      timeout: 15_000,
    });
    await page.locator('[data-testid="step-view"]').waitFor();
    await shot(page, "agent-entry-graph-tool-call-opens-calls-1440-light");
    await finish(watched);
  }, 180_000);
});
