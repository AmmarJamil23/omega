import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { readChatPromptFile } from "./prompt-file.js";

const temporaryDirectories: string[] = [];

afterEach(async () => {
  await Promise.all(temporaryDirectories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })));
});

describe("readChatPromptFile", () => {
  it("preserves a file's newlines verbatim", async () => {
    const directory = await mkdtemp(path.join(os.tmpdir(), "omega-prompt-file-"));
    temporaryDirectories.push(directory);
    const promptPath = path.join(directory, "prompt.md");
    await writeFile(promptPath, "first line\n\nsecond line\n", "utf8");

    await expect(readChatPromptFile(promptPath, directory)).resolves.toBe("first line\n\nsecond line\n");
  });

  it("joins stdin chunks without splitting them into turns", async () => {
    async function* chunks(): AsyncIterable<string> {
      yield "first line\n";
      yield "second line\nthird line";
    }

    await expect(readChatPromptFile("-", process.cwd(), chunks())).resolves.toBe("first line\nsecond line\nthird line");
  });
});
