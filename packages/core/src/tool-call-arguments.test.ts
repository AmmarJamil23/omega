import { describe, expect, it } from "vitest";
import { toolCallArguments } from "./tool-call-arguments.js";

describe("toolCallArguments", () => {
  it("parses JSON object text, and keeps an object as it is", () => {
    expect(toolCallArguments("{\"path\":\"src\"}")).toEqual({ arguments: { path: "src" } });
    const sent = { path: "src" };
    expect(toolCallArguments(sent)).toEqual({ arguments: sent });
    expect(toolCallArguments(sent).arguments).toBe(sent);
  });

  it("reads no value, empty text and whitespace as no arguments, not an error", () => {
    for (const value of [undefined, "", " \n"]) expect(toolCallArguments(value)).toEqual({ arguments: {} });
  });

  it("names text that is not one JSON object instead of returning a silent {}", () => {
    expect(toolCallArguments("{\"path\":\"src\"")).toEqual({
      arguments: {},
      argumentsError: expect.stringMatching(/^arguments are not valid JSON \(.+; 13 characters\)$/)
    });
    expect(toolCallArguments("[\"src\"]")).toEqual({ arguments: {}, argumentsError: "arguments must be a JSON object, got an array" });
    expect(toolCallArguments("\"src\"")).toEqual({ arguments: {}, argumentsError: "arguments must be a JSON object, got string" });
  });

  it.each([
    "<|im_start|>",
    "[INST]",
    "<tool_call>",
    "<|START_OF_FUNCTION_CALL|>",
    "<start_of_turn>",
    "<｜tool▁call▁begin｜>"
  ])("refuses a structural protocol marker %s before execution", (marker) => {
    expect(toolCallArguments(JSON.stringify({ name: `${marker}assistant` }))).toEqual({
      arguments: {},
      argumentsError: "arguments contain chat-template or tool-protocol control text; re-send the call without protocol markers"
    });
  });

  it("keeps protocol-looking text that is legitimate tool data", () => {
    const write = { path: "templates/chat.jinja", content: "{{ '<|im_start|>' + message.role }}" };
    const edit = { path: "src/file.ts", edits: [{ oldString: "<|user|>", newString: "<function=write>" }] };
    expect(toolCallArguments(write)).toEqual({ arguments: write });
    expect(toolCallArguments(edit)).toEqual({ arguments: edit });
    expect(toolCallArguments({ command: "grep -rn '<tool_call>' src" })).toEqual({
      arguments: { command: "grep -rn '<tool_call>' src" }
    });
    expect(toolCallArguments({ path: "src/file.ts<|im_start|>" })).toEqual({
      arguments: { path: "src/file.ts<|im_start|>" }
    });
  });

  it("checks native object arguments and nested strings without rejecting ordinary text", () => {
    expect(toolCallArguments({ path: "src/file.ts", edits: [{ oldString: "[not a marker]", newString: "clean" }] })).toEqual({
      arguments: { path: "src/file.ts", edits: [{ oldString: "[not a marker]", newString: "clean" }] }
    });
    expect(toolCallArguments({ name: "<function=write>" })).toEqual({
      arguments: {},
      argumentsError: "arguments contain chat-template or tool-protocol control text; re-send the call without protocol markers"
    });
  });

  it.each([
    "echo <|im_start|>assistant",
    "<|im_start|><|assistant|>",
    "prefix <tool_call>{\"name\":\"write\"}"
  ])("refuses a structural marker after ordinary text: %s", (value) => {
    expect(toolCallArguments({ name: value })).toEqual({
      arguments: {},
      argumentsError: "arguments contain chat-template or tool-protocol control text; re-send the call without protocol markers"
    });
  });

  it("keeps protocol markers in search, shell, and editor payloads", () => {
    const grep = { pattern: "<tool_call>", literal: true, path: "src" };
    expect(toolCallArguments(grep)).toEqual({ arguments: grep });
    expect(toolCallArguments(JSON.stringify(grep))).toEqual({ arguments: grep });
    expect(toolCallArguments({ query: "<|im_start|>assistant" })).toEqual({
      arguments: { query: "<|im_start|>assistant" }
    });
    const shell = { command: "rg -n \"<|im_start|> packages\"" };
    expect(toolCallArguments(shell)).toEqual({ arguments: shell });
    expect(toolCallArguments({ command: "grep -rn '<|im_start|>assistant' templates" })).toEqual({
      arguments: { command: "grep -rn '<|im_start|>assistant' templates" }
    });
    expect(toolCallArguments({ stdin: "<|im_start|>user\nhi<|im_end|>" })).toEqual({
      arguments: { stdin: "<|im_start|>user\nhi<|im_end|>" }
    });
    expect(toolCallArguments({ args: ["-c", "print('<|im_start|>assistant')"] })).toEqual({
      arguments: { args: ["-c", "print('<|im_start|>assistant')"] }
    });
    expect(toolCallArguments({ code: "print('<|im_start|>user')" })).toEqual({
      arguments: { code: "print('<|im_start|>user')" }
    });
    const editor = {
      file_text: "<|im_start|>assistant",
      old_str: "<|im_start|>user",
      new_str: "<|im_end|>",
      insert_text: "<tool_call>"
    };
    expect(toolCallArguments(editor)).toEqual({ arguments: editor });
  });

  it("handles wide native arrays without a call-stack overflow", () => {
    const args = Array.from({ length: 140000 }, () => "clean");
    expect(toolCallArguments({ args }).arguments).toBeDefined();
  });

  it("does not recurse through the JavaScript call stack for deeply nested native arguments", () => {
    let value: Record<string, unknown> = { marker: "clean" };
    for (let index = 0; index < 20000; index++) value = { nested: value };
    expect(toolCallArguments(value)).toEqual({ arguments: value });
  });
});
