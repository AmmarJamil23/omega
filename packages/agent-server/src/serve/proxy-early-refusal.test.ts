// The serve front forwards a body Studio refuses before reading it (413 body_too_large on a Content-Length over the
// route's limit): the caller gets Studio's typed refusal, and the caller's keep-alive connection stays usable, so its
// next requests are answered instead of failing with a reset. Deterministic: a loopback upstream that refuses early.
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { forwardRequest } from "./proxy.js";

const LIMIT = 2_000_000;
const servers: Server[] = [];
afterEach(async () => {
  await Promise.all(
    servers.splice(0).map(
      (server) =>
        new Promise<void>((resolve) => {
          server.closeAllConnections();
          server.close(() => resolve());
        }),
    ),
  );
});

async function listening(server: Server): Promise<number> {
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return (server.address() as AddressInfo).port;
}

async function setup() {
  const unavailable: unknown[] = [];
  const upstream = createServer((req, res) => {
    if (Number(req.headers["content-length"] ?? 0) > LIMIT) {
      // As Studio's readBody: refuse on the declared length, leaving the body to drain.
      req.resume();
      res.writeHead(413, { "content-type": "application/json; charset=utf-8" });
      res.end(JSON.stringify({ error: { code: "body_too_large" } }));
      return;
    }
    let bytes = 0;
    req.on("data", (chunk: Buffer) => {
      bytes += chunk.byteLength;
    });
    req.on("end", () => {
      res.writeHead(200, { "content-type": "application/json; charset=utf-8" });
      res.end(JSON.stringify({ bytes }));
    });
  });
  const upstreamPort = await listening(upstream);
  const front = createServer((req, res) => {
    void forwardRequest(req, res, {
      upstream: { host: "127.0.0.1", port: upstreamPort },
      authorization: null,
      onUnavailable: (response, error) => {
        unavailable.push(error);
        response.writeHead(502);
        response.end();
      },
    });
  });
  return { url: `http://127.0.0.1:${await listening(front)}`, unavailable };
}

describe("a piped body Studio refuses before reading it", () => {
  it("reaches the caller as Studio's 413, and the caller's next requests are answered, not reset", async () => {
    const { url, unavailable } = await setup();
    const post = (body: string) =>
      fetch(`${url}/studio/v1/threads/import`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body,
      });
    const refused = await post(" ".repeat(LIMIT + 1) + "{}");
    expect(refused.status).toBe(413);
    expect(await refused.json()).toEqual({ error: { code: "body_too_large" } });
    for (let index = 0; index < 4; index += 1) {
      const answered = await post("{}");
      expect(answered.status).toBe(200);
      expect(await answered.json()).toEqual({ bytes: 2 });
    }
    expect(unavailable).toEqual([]);
  }, 30_000);
});
