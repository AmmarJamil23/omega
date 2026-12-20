import { describe, expect, it } from "vitest";
import {
  ANTIGRAVITY_BACKEND,
  ANTIGRAVITY_DEFAULT_MODEL,
  AntigravityModelProvider,
} from "./antigravity-backend.js";

describe("Antigravity model backend", () => {
  it("uses the official agy route identity and subscription default", () => {
    const provider = new AntigravityModelProvider({ env: { PATH: "" } });
    expect(provider.id).toBe(ANTIGRAVITY_DEFAULT_MODEL);
    expect(provider.requestModel).toBe(ANTIGRAVITY_DEFAULT_MODEL);
    expect(ANTIGRAVITY_BACKEND).toBe("antigravity");
    expect(provider.billingSource).toBe("caller");
  });

  it("refuses host tools until the ACP bridge is available", async () => {
    const provider = new AntigravityModelProvider({ env: { PATH: "" } });
    const request = {
      agent: { id: "test", model: ANTIGRAVITY_DEFAULT_MODEL, instructions: "" },
      messages: [],
      tools: [{ name: "shell", description: "shell", inputSchema: { type: "object" } }],
      modalities: ["text"],
    } as never;
    await expect(
      (async () => {
        for await (const _event of provider.stream(request)) {
          // The route must reject before starting agy when host tools are present.
        }
      })(),
    ).rejects.toThrow("supports text turns");
  });
});
