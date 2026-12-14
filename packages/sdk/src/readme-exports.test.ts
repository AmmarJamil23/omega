// @omega/sdk - the npm README names only symbols this package exports.
//
// The README is the package's npm page. Its quickstart imports from the package root and its
// "Agent builders" line lists root exports, so both are checked against the facade's real
// value exports: a symbol that lives only in @omega/core (createProviderFromModel, defineWorkflow,
// defineCrew) fails here instead of giving a reader `undefined`.

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import * as sdk from "./index.js";

const README = readFileSync(new URL("../README.md", import.meta.url), "utf8");
const PACKAGE = "@future-agi/omega-sdk";

function rootImports(markdown: string): string[] {
  const names: string[] = [];
  for (const fence of markdown.matchAll(/```(?:ts|typescript|js|javascript)\n([\s\S]*?)```/g)) {
    for (const statement of fence[1].matchAll(/import\s*\{([^}]*)\}\s*from\s*"([^"]+)"/g)) {
      if (statement[2] !== PACKAGE) continue;
      for (const part of statement[1].split(",")) {
        const item = part.trim();
        if (item === "" || item.startsWith("type ")) continue;
        names.push(item.split(/\s+as\s+/)[0]);
      }
    }
  }
  return names;
}

describe("packages/sdk/README.md", () => {
  it("imports only root value exports in its code samples", () => {
    const names = rootImports(README);
    expect(names.length).toBeGreaterThan(0);
    for (const name of names) expect(Object.keys(sdk), `${name} is imported from ${PACKAGE} in README.md`).toContain(name);
  });

  it("lists only root exports as the SDK's agent builders", () => {
    const line = README.split("\n").find((entry) => entry.startsWith("- **Agent builders**"));
    expect(line).toBeDefined();
    const listed = (line ?? "").split(", re-exported")[0];
    const names = [...listed.matchAll(/`([A-Za-z_$][\w$]*)`/g)].map((match) => match[1]);
    expect(names.length).toBeGreaterThan(0);
    for (const name of names) expect(Object.keys(sdk), `${name} is listed as an SDK export in README.md`).toContain(name);
  });
});
