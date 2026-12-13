import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { envProxyFetch, isBypassedByNoProxy, resolveEnvProxyUrl } from "./env-proxy-fetch.js";

describe("envProxyFetch (HTTP_PROXY / HTTPS_PROXY / NO_PROXY)", () => {
  const servers: http.Server[] = [];

  afterEach(async () => {
    for (const server of servers.splice(0)) {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  async function startProxyServer(
    handler: http.RequestListener,
    onConnect?: (req: http.IncomingMessage, socket: import("node:stream").Duplex) => void
  ): Promise<string> {
    const server = http.createServer(handler);
    if (onConnect) server.on("connect", onConnect);
    servers.push(server);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
    const addr = server.address() as AddressInfo;
    return `http://127.0.0.1:${addr.port}`;
  }

  it("resolves HTTP_PROXY, HTTPS_PROXY, and respects NO_PROXY bypass rules", () => {
    const env = {
      HTTP_PROXY: "http://proxy.internal:8080",
      HTTPS_PROXY: "http://secure-proxy.internal:8443",
      NO_PROXY: "localhost,127.0.0.1,.corp.local,api.direct.test:9000"
    };
    expect(resolveEnvProxyUrl("http://example.com/v1", env)?.href).toBe("http://proxy.internal:8080/");
    expect(resolveEnvProxyUrl("https://example.com/v1", env)?.href).toBe("http://secure-proxy.internal:8443/");
    expect(resolveEnvProxyUrl("http://localhost:3000/health", env)).toBeUndefined();
    expect(resolveEnvProxyUrl("http://127.0.0.1:4395/studio/v1/info", env)).toBeUndefined();
    expect(resolveEnvProxyUrl("https://svc.corp.local/api", env)).toBeUndefined();
    expect(resolveEnvProxyUrl("https://api.direct.test:9000/ok", env)).toBeUndefined();
    expect(resolveEnvProxyUrl("https://api.direct.test:443/ok", env)?.href).toBe("http://secure-proxy.internal:8443/");
    expect(isBypassedByNoProxy(new URL("https://any.example/"), { NO_PROXY: "*" })).toBe(true);
  });

  it("routes outbound HTTP requests through HTTP_PROXY instead of failing on unresolvable host", async () => {
    let seenUrl = "";
    let seenHost = "";
    let seenAuth = "";
    const proxyUrl = await startProxyServer((req, res) => {
      seenUrl = req.url ?? "";
      seenHost = String(req.headers.host ?? "");
      seenAuth = String(req.headers.authorization ?? "");
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ proxied: true }));
    });

    const token = "synthetic-bearer-token-999999";
    const res = await envProxyFetch(
      "http://unresolvable.invalid/workspace/deployments",
      { method: "GET", headers: { authorization: `Bearer ${token}` } },
      { env: { HTTP_PROXY: proxyUrl } }
    );

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ proxied: true });
    expect(seenUrl).toBe("http://unresolvable.invalid/workspace/deployments");
    expect(seenHost).toBe("unresolvable.invalid");
    expect(seenAuth).toBe(`Bearer ${token}`);
  });

  it("sends HTTPS CONNECT through HTTPS_PROXY and never leaks Authorization or proxy credentials on error", async () => {
    let seenConnectAuthority = "";
    const proxyUrl = await startProxyServer(
      (_req, res) => {
        res.writeHead(405);
        res.end();
      },
      (req, socket) => {
        seenConnectAuthority = req.url ?? "";
        socket.write("HTTP/1.1 502 Bad Gateway\r\n\r\n");
        socket.end();
      }
    );
    const parsedProxy = new URL(proxyUrl);
    const authedProxy = `http://proxyuser:SuperSecretProxyPass123@${parsedProxy.host}`;
    const bearer = "SuperSecretBearerToken987654";

    let caught: unknown;
    try {
      await envProxyFetch(
        "https://control-plane.invalid/workspace/deployments",
        { method: "GET", headers: { authorization: `Bearer ${bearer}` } },
        { env: { HTTPS_PROXY: authedProxy } }
      );
    } catch (err) {
      caught = err;
    }

    expect(seenConnectAuthority).toBe("control-plane.invalid:443");
    expect(caught).toBeInstanceOf(TypeError);
    const rendered = `${String(caught)} ${caught instanceof Error && caught.cause ? String(caught.cause) : ""}`;
    expect(rendered).toContain("502");
    expect(rendered).not.toContain(bearer);
    expect(rendered).not.toContain("SuperSecretProxyPass123");
  });
});
