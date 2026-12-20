import { describe, expect, it } from "vitest";
import {
  AnthropicMessagesProvider,
  ChatCompletionsCompatibleProvider,
  StructuredResponsesProvider,
  type ModelProvider
} from "./models.js";
import { orderedPromptSchema, orderedPromptTools } from "./prompt-cache.js";
import type { ModelRequest, ModelToolSchema } from "./types.js";

type Wire = "chat" | "responses" | "anthropic";

function tool(name: string, schema: Record<string, unknown>): ModelToolSchema {
  return { name, description: `Run ${name}`, inputSchema: schema as ModelToolSchema["inputSchema"] };
}

function request(tools: readonly ModelToolSchema[]): ModelRequest {
  return {
    agent: { id: "prefix-test", name: "PrefixTest", instructions: "Be precise.", model: "test" },
    messages: [
      { role: "system", content: "Rules." },
      { role: "user", content: "Hello." }
    ],
    tools,
    modalities: ["text"]
  };
}

function provider(wire: Wire, fetch: typeof globalThis.fetch): ModelProvider {
  const base = { id: `prefix-${wire}`, model: "test", baseUrl: "https://model.invalid", fetch };
  return wire === "anthropic"
    ? new AnthropicMessagesProvider({ ...base, authMode: "apiKey", token: () => "fixture" })
    : wire === "chat" ? new ChatCompletionsCompatibleProvider(base) : new StructuredResponsesProvider(base);
}

async function capture(wire: Wire, inputs: readonly ModelRequest[]): Promise<string[]> {
  const bodies: string[] = [];
  const fetch: typeof globalThis.fetch = async (_url, init) => {
    bodies.push(String(init?.body ?? ""));
    return Response.json(wire === "anthropic"
      ? { id: "m1", content: [{ type: "text", text: "ok" }], stop_reason: "end_turn" }
      : wire === "chat" ? { choices: [{ message: { content: "ok" } }] } : { output: [] });
  };
  const route = provider(wire, fetch);
  for (const input of inputs) await route.generate(input);
  return bodies;
}

describe("stable provider prompt prefixes", () => {
  it("sorts tools and nested schema keys without mutating inputs", () => {
    const input = tool("zeta", {
      type: "object",
      properties: { z: { type: "string", description: "z" }, a: { type: "number" } },
      required: ["a"]
    });
    const before = JSON.stringify(input);
    expect(orderedPromptTools([input, tool("alpha", { type: "object" })]).map(({ name }) => name)).toEqual(["alpha", "zeta"]);
    expect(Object.keys(orderedPromptSchema(input.inputSchema) as Record<string, unknown>)).toEqual(["properties", "required", "type"]);
    expect(JSON.stringify(input)).toBe(before);
  });

  it("emits identical request bytes for registration and schema-property order", async () => {
    const first = [
      tool("zeta.tool", { type: "object", properties: { y: { type: "string" }, x: { type: "number" } } }),
      tool("alpha.tool", { properties: { b: { type: "boolean" }, a: { type: "string" } }, type: "object" })
    ];
    const second = [
      tool("alpha.tool", { type: "object", properties: { a: { type: "string" }, b: { type: "boolean" } } }),
      tool("zeta.tool", { properties: { x: { type: "number" }, y: { type: "string" } }, type: "object" })
    ];

    for (const wire of ["chat", "responses", "anthropic"] as const) {
      const bodies = await capture(wire, [request(first), request(second)]);
      expect(bodies[0]).toBe(bodies[1]);
    }
  });

  it("allocates collision suffixes from canonical tool order", async () => {
    const first = [tool("records/lookup", { type: "object" }), tool("records.lookup", { type: "object" })];
    const second = [tool("records.lookup", { type: "object" }), tool("records/lookup", { type: "object" })];

    for (const wire of ["chat", "responses", "anthropic"] as const) {
      const bodies = await capture(wire, [request(first), request(second)]);
      expect(bodies[0]).toBe(bodies[1]);
    }
  });

  it("puts stable instructions and tools before the changing turn", async () => {
    for (const wire of ["chat", "responses", "anthropic"] as const) {
      const [serialized] = await capture(wire, [request([
        tool("zeta", { type: "object" }),
        tool("alpha", { type: "object" })
      ])]);
      const keys = Object.keys(JSON.parse(serialized) as Record<string, unknown>);
      if (wire === "chat") {
        expect(keys.indexOf("tools")).toBeLessThan(keys.indexOf("messages"));
      } else if (wire === "responses") {
        expect(keys.indexOf("instructions")).toBeLessThan(keys.indexOf("input"));
        expect(keys.indexOf("tools")).toBeLessThan(keys.indexOf("input"));
      } else {
        expect(keys.indexOf("system")).toBeLessThan(keys.indexOf("messages"));
        expect(keys.indexOf("tools")).toBeLessThan(keys.indexOf("messages"));
        expect(keys.indexOf("messages")).toBeLessThan(keys.indexOf("max_tokens"));
      }
    }
  });
});
