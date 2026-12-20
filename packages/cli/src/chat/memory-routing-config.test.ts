import { describe, expect, it } from "vitest";
import { mergeChatConfigs, pickChatConfig } from "./config.js";

describe("chat memory backend config", () => {
  it("accepts file routes by scope, kind, and embedder while ignoring malformed entries", () => {
    const config = pickChatConfig({
      chat: {
        memory: {
          backends: [
            { type: "file", path: ".omega/preferences.json", scopes: ["user"], kinds: ["preference"], embedder: "ollama" },
            { type: "file", path: ".omega/project.json", scopes: ["workspace"] },
            { type: "postgres", path: ".omega/nope.json" },
            { type: "file", path: "" },
          ],
        },
      },
    });
    expect(config.memory).toEqual({
      backends: [
        { type: "file", path: ".omega/preferences.json", scopes: ["user"], kinds: ["preference"], embedder: "ollama" },
        { type: "file", path: ".omega/project.json", scopes: ["workspace"] },
      ],
    });
  });

  it("lets a project memory route replace the user route without changing the default config", () => {
    const merged = mergeChatConfigs(
      { memory: { backends: [{ type: "file", path: "user.json", kinds: ["preference"] }] } },
      { memory: { backends: [{ type: "file", path: "project.json", scopes: ["workspace"] }] } },
    );
    expect(merged.config.memory).toEqual({
      backends: [{ type: "file", path: "project.json", scopes: ["workspace"] }],
    });
    expect(merged.diagnostics).toEqual([]);
  });
});
