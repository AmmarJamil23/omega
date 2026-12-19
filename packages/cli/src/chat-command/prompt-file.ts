import { readFile } from "node:fs/promises";
import path from "node:path";

/** Read a prompt file verbatim, or collect all of stdin when the path is `-`. */
export async function readChatPromptFile(
  promptFile: string,
  baseDir: string,
  stdin?: AsyncIterable<string>
): Promise<string> {
  if (promptFile !== "-") {
    return readFile(path.resolve(baseDir, promptFile), "utf8");
  }
  const source = stdin ?? process.stdin;
  if (source === process.stdin) process.stdin.setEncoding("utf8");
  const chunks: string[] = [];
  for await (const chunk of source as AsyncIterable<string | Buffer>) {
    chunks.push(typeof chunk === "string" ? chunk : chunk.toString("utf8"));
  }
  return chunks.join("");
}
