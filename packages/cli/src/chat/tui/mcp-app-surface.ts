import { randomBytes } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { JsonObject } from "@omega/core";

const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost"]);
const TOKEN_LENGTH = 32;

export interface McpInteractiveView {
  readonly resourceUri: string;
  readonly resourceText?: string;
  readonly input?: JsonObject;
  readonly result?: JsonObject;
}

export interface McpInteractiveViewServer {
  readonly port: number;
  readonly url: string;
  close(): Promise<void>;
}

function escapeScriptJson(value: unknown): string {
  return JSON.stringify(value)
    .replace(/</g, "\\u003c")
    .replace(/>/g, "\\u003e")
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");
}

function page(view: McpInteractiveView): string {
  const resource =
    view.resourceText ??
    "<!doctype html><html><body><p>This MCP App did not return an embeddable resource.</p></body></html>";
  const init = {
    resourceUri: view.resourceUri,
    toolInput: view.input ?? {},
    toolResult: view.result ?? {},
  };
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="referrer" content="no-referrer"><title>Interactive view</title><style>html,body{height:100%;margin:0}iframe{border:0;width:100%;height:100%;min-height:420px}</style></head><body><iframe id="app" title="Interactive MCP view" sandbox="allow-scripts"></iframe><script>
const frame=document.getElementById("app");
const init=${escapeScriptJson(init)};
frame.srcdoc=${escapeScriptJson(resource)};
frame.addEventListener("load",()=>{
  const target=frame.contentWindow;
  if(!target)return;
  target.postMessage({jsonrpc:"2.0",id:"omega-ui-init",method:"ui/initialize",params:init},"*");
  target.postMessage({jsonrpc:"2.0",method:"ui/notifications/tool-result",params:{content:init.toolResult}},"*");
});
window.addEventListener("message",event=>{
  if(event.source!==frame.contentWindow||!event.data||typeof event.data!=="object")return;
  const message=event.data;
  const method=typeof message.method==="string"?message.method:(message.type==="tools/call"?"tools/call":"");
  if(method!=="tools/call")return;
  frame.contentWindow?.postMessage({jsonrpc:"2.0",id:message.id??null,error:{code:-32601,message:"Interactive view tool calls are read-only for now; use the normal approval gate."}},"*");
});
</script></body></html>`;
}

function validView(view: McpInteractiveView): boolean {
  return (
    view.resourceUri.startsWith("ui://") &&
    view.resourceUri.length <= 2048 &&
    (view.resourceText === undefined || view.resourceText.length <= 1_048_576)
  );
}

export async function startMcpInteractiveViewServer(
  view: McpInteractiveView,
): Promise<McpInteractiveViewServer> {
  if (!validView(view)) throw new Error("Invalid MCP interactive view.");
  const token = randomBytes(TOKEN_LENGTH / 2).toString("base64url");
  const server: Server = createServer((request, response) => {
    const send = (
      status: number,
      body: string,
      contentType = "text/plain; charset=utf-8",
    ): void => {
      response.writeHead(status, {
        "content-type": contentType,
        "cache-control": "no-store",
        "x-content-type-options": "nosniff",
        "referrer-policy": "no-referrer",
        "content-security-policy":
          "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; frame-src 'self' data:",
      });
      response.end(body);
    };
    const hostHeader = request.headers.host ?? "";
    const hostname = hostHeader.replace(/:\d+$/u, "").toLowerCase();
    if (!LOOPBACK_HOSTS.has(hostname)) {
      send(403, "This interactive view only opens on the machine that made it.\n");
      return;
    }
    if (request.method !== "GET" || request.url?.split("?", 1)[0] !== `/mcp-app/${token}`) {
      send(404, "Not found.\n");
      return;
    }
    send(200, page(view), "text/html; charset=utf-8");
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  server.unref();
  const address = server.address();
  const port = typeof address === "object" && address !== null ? address.port : 0;
  return {
    port,
    url: `http://127.0.0.1:${port}/mcp-app/${token}`,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

export function renderMcpInteractiveViewPage(view: McpInteractiveView): string {
  return page(view);
}
