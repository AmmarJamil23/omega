// A module outside both admitted roots is refused with a message that names the file and the admitted directories,
// so the person running `omega dev` can tell what was refused and why. The rule itself (what is admitted) is unchanged
// and covered by caller-guard-policy.test.ts; policy.ts and worker-main.ts carry the same twin block.
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { admitLocation } from "./policy.js";

const scratches: string[] = [];
afterEach(() => { for (const dir of scratches.splice(0)) rmSync(dir, { recursive: true, force: true }); });

function scratch(): string {
  const dir = realpathSync.native(mkdtempSync(path.join(tmpdir(), "outside-roots-message-")));
  scratches.push(dir);
  return dir;
}

function file(at: string): string {
  mkdirSync(path.dirname(at), { recursive: true });
  writeFileSync(at, "export const marker = 1;\n");
  return at;
}

function refusal(action: () => unknown): { code?: string; message: string } {
  try {
    action();
  } catch (error) {
    return error as { code?: string; message: string };
  }
  throw new Error("expected a refusal");
}

describe("a module outside the admitted roots is refused by name", () => {
  it("names the refused file, the project root and the runtime directory", () => {
    const dir = scratch();
    const project = path.join(dir, "project");
    const runtime = path.join(dir, "runtime");
    mkdirSync(project); mkdirSync(runtime);
    const outside = file(path.join(dir, "elsewhere", "helper.mjs"));
    const error = refusal(() => admitLocation(pathToFileURL(outside).href, { projectRoot: project, installedRuntimeRoot: runtime }, "project"));
    expect(error.code).toBe("POLICY_DENIED");
    expect(error.message).toBe(
      `The module file ${outside} is outside the admitted project root (${project}) and the installed Omega runtime directory (${runtime}).`
    );
  });

  it("says when the file is a dependency installed in a node_modules folder above the project root", () => {
    const dir = scratch();
    const workspace = path.join(dir, "workspace");
    const project = path.join(workspace, "agents");
    const runtime = path.join(workspace, "node_modules", "@future-agi", "omega");
    mkdirSync(project, { recursive: true }); mkdirSync(runtime, { recursive: true });
    const dependency = file(path.join(workspace, "node_modules", "zod", "index.js"));
    const error = refusal(() => admitLocation(pathToFileURL(dependency).href, { projectRoot: project, installedRuntimeRoot: runtime }, "project"));
    expect(error.code).toBe("POLICY_DENIED");
    expect(error.message).toBe(
      `The module file ${dependency} is outside the admitted project root (${project}) and the installed Omega runtime directory (${runtime}).` +
        ` It resolves from ${path.join(workspace, "node_modules")}, a folder above the project root; the project's dependencies must be installed inside the project root.`
    );
  });

  it("does not claim a parent folder for a node_modules that is not above the project root", () => {
    const dir = scratch();
    const project = path.join(dir, "project");
    const runtime = path.join(dir, "runtime");
    mkdirSync(project); mkdirSync(runtime);
    const sibling = file(path.join(dir, "other", "node_modules", "dep", "index.js"));
    const error = refusal(() => admitLocation(pathToFileURL(sibling).href, { projectRoot: project, installedRuntimeRoot: runtime }, "project"));
    expect(error.code).toBe("POLICY_DENIED");
    expect(error.message).toContain(sibling);
    expect(error.message).not.toContain("a folder above the project root");
  });

  it("before the project loads, names the runtime directory and says no project root is admitted yet", () => {
    const dir = scratch();
    const project = path.join(dir, "project");
    const runtime = path.join(dir, "runtime");
    mkdirSync(runtime);
    const early = file(path.join(project, "workflow.mjs"));
    const error = refusal(() => admitLocation(pathToFileURL(early).href, { projectRoot: project, installedRuntimeRoot: runtime }, "bootstrap"));
    expect(error.code).toBe("POLICY_DENIED");
    expect(error.message).toBe(
      `The module file ${early} is outside the installed Omega runtime directory (${runtime}); no project root is admitted before the project loads.`
    );
  });
});
