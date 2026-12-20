import { describe, expect, it } from "vitest";
import { renderMcpInteractiveViewPage } from "./mcp-app-surface.js";

describe("MCP interactive view surface", () => {
  it("embeds the server resource in a sandbox and sends the read-only ext-apps context", () => {
    const html = renderMcpInteractiveViewPage({
      resourceUri: "ui://demo/picker",
      resourceText: "<script>window.parent.postMessage({method:'tools/call',id:1}, '*')</script>",
      input: { query: "roadmap" },
      result: { content: [{ type: "text", text: "fallback" }] }
    });
    expect(html).toContain('sandbox="allow-scripts"');
    expect(html).toContain("ui/initialize");
    expect(html).toContain("ui/notifications/tool-result");
    expect(html).toContain("Interactive view tool calls are read-only");
    expect(html).not.toContain("sandbox=\"allow-scripts allow-same-origin\"");
  });
});
