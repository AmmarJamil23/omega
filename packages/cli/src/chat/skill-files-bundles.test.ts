import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { discoverSkillFiles } from "./skill-files.js";
import { loadLearnedSkillSet } from "./learned-skills-loader.js";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe("portable SKILL.md bundles", () => {
  it("exposes regular bundled files and allowed-tools as an approval request", async () => {
    const workspace = mkdtempSync(path.join(tmpdir(), "omega-skill-bundle-"));
    const omegaHome = mkdtempSync(path.join(tmpdir(), "omega-skill-bundle-home-"));
    roots.push(workspace, omegaHome);
    const env = { OMEGA_HOME: omegaHome };
    const skill = path.join(omegaHome, "skills", "release-notes");
    mkdirSync(path.join(skill, "scripts"), { recursive: true });
    writeFileSync(path.join(skill, "SKILL.md"), [
      "---",
      "name: release-notes",
      "description: Draft release notes.",
      "allowed-tools:",
      "  - terminal_exec",
      "  - file_read",
      "---",
      "Read scripts/release.js before asking to run it."
    ].join("\n"));
    writeFileSync(path.join(skill, "scripts", "release.js"), "console.log('release');\n");
    writeFileSync(path.join(skill, "template.md"), "## Changes\n");

    const found = await discoverSkillFiles({ workspaceRoot: workspace, env, projectAllowed: true });
    expect(found.entries).toHaveLength(1);
    expect(found.entries[0]?.requestedTools).toEqual(["terminal_exec", "file_read"]);
    expect(found.entries[0]?.bundledFiles.map((file) => [file.path, file.text])).toEqual([
      ["scripts/release.js", "console.log('release');\n"],
      ["template.md", "## Changes\n"]
    ]);

    const loaded = await loadLearnedSkillSet({ workspaceRoot: workspace, env });
    const result = await loaded.tools[0]!.execute({ name: "release-notes" }, {} as never) as {
      requestedTools: string[];
      bundledFiles: { path: string; text: string }[];
    };
    expect(result.requestedTools).toEqual(["terminal_exec", "file_read"]);
    expect(result.bundledFiles.map((file) => [file.path, file.text])).toEqual([
      ["scripts/release.js", "console.log('release');\n"],
      ["template.md", "## Changes\n"]
    ]);
  });
});
