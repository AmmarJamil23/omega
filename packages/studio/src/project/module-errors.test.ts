import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { importLoadError } from "./module-errors.js";

// Node's own ERR_MODULE_NOT_FOUND for a relative import that resolved to a missing file.
function notFound(missing: string, importer: string): Error {
  return Object.assign(new Error(`Cannot find module '${missing}' imported from ${importer}`), {
    code: "ERR_MODULE_NOT_FOUND",
  });
}

describe("importLoadError for a .js import of a TypeScript source (omega dev, Node type stripping)", () => {
  let root: string;
  beforeEach(() => {
    root = mkdtempSync(path.join(tmpdir(), "omega-module-errors-"));
  });
  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  it("names the .ts source and the import to write when ./tools.js is missing but tools.ts exists (prod cli_crash fcda54b8)", () => {
    writeFileSync(path.join(root, "tools.ts"), "export const tools = [];\n");
    const error = importLoadError(
      notFound(path.join(root, "tools.js"), path.join(root, "quickstart.ts")),
      {
        id: "workflow",
        module: "./quickstart.ts",
        root,
      },
    );
    expect(error.code).toBe("module_failed");
    expect(error.message).toBe(
      'Entry "workflow": ./quickstart.ts imports ./tools.js, which does not exist; its TypeScript source ./tools.ts does. omega dev runs TypeScript with Node\'s type stripping, which does not map a .js import to the .ts file.',
    );
    expect(error.hint).toBe(
      'Import ./tools.ts instead of ./tools.js (TypeScript allows it with "allowImportingTsExtensions"), then restart omega dev.',
    );
  });

  it("maps .mjs to .mts and finds a .tsx source", () => {
    writeFileSync(path.join(root, "util.mts"), "export {};\n");
    writeFileSync(path.join(root, "view.tsx"), "export {};\n");
    const mjs = importLoadError(notFound(path.join(root, "util.mjs"), path.join(root, "app.ts")), {
      id: "app",
      module: "./app.ts",
      root,
    });
    expect(mjs.hint).toContain("Import ./util.mts instead of ./util.mjs");
    const tsx = importLoadError(notFound(path.join(root, "view.js"), path.join(root, "app.ts")), {
      id: "app",
      module: "./app.ts",
      root,
    });
    expect(tsx.hint).toContain("Import ./view.tsx instead of ./view.js");
  });

  it("keeps the plain missing-file error when no TypeScript source exists", () => {
    const error = importLoadError(
      notFound(path.join(root, "tools.js"), path.join(root, "quickstart.ts")),
      {
        id: "workflow",
        module: "./quickstart.ts",
        root,
      },
    );
    expect(error).toEqual({
      code: "module_failed",
      message: 'Entry "workflow": ./quickstart.ts imports ./tools.js, which does not exist.',
      hint: "Fix the import path in that module.",
    });
  });

  it("still reports a missing package as missing_dependency", () => {
    const error = importLoadError(
      Object.assign(
        new Error(`Cannot find package 'zod' imported from ${path.join(root, "app.ts")}`),
        { code: "ERR_MODULE_NOT_FOUND" },
      ),
      { id: "app", module: "./app.ts", root },
    );
    expect(error.code).toBe("missing_dependency");
  });
});
