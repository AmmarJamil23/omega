import * as fs from "node:fs";
import * as http from "node:http";
import * as net from "node:net";
import { once } from "node:events";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runInNewContext } from "node:vm";
import { afterEach, describe, expect, it } from "vitest";
import { FRONT_FORWARDER_SCRIPT, FRONT_TARGET_PATH } from "./front-proxy.js";

interface ManagedStub {
  readonly port: number;
  readonly revision: number;
  setDraining: (on: boolean) => void;
  setStopping: (on: boolean) => void;
  close: () => Promise<void>;
}

const cleanups: Array<() => void | Promise<unknown>> = [];

afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) {
    await fn();
  }
});

async function startManagedStub(revision: number): Promise<ManagedStub> {
  let draining = false;
  let stopping = false;
  const server = http.createServer((req, res) => {
    const pathname = (req.url ?? "/").split("?")[0];
    if (pathname === "/health") {
      if (draining && stopping) {
        res.writeHead(503, { "content-type": "application/json", "retry-after": "0", connection: "close" });
        res.end(JSON.stringify({ error: { code: "server_closing" }, revision }));
        return;
      }
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ status: "ok", revision }));
      return;
    }
    if (req.method === "POST" && pathname === "/studio/v1/runs/wait") {
      if (draining) {
        // Mirror front-server.ts: hold unread until stopping() is true (after aimFront), then answer 503 Retry-After: 0.
        const waitForStop = () => {
          if (stopping) {
            req.resume();
            res.writeHead(503, { "content-type": "application/json", "retry-after": "0", connection: "close" });
            res.end(JSON.stringify({ error: { code: "server_closing", message: "draining" } }));
            return;
          }
          if (req.destroyed || res.destroyed) return;
          setTimeout(waitForStop, 10);
        };
        waitForStop();
        return;
      }
      const chunks: Buffer[] = [];
      req.on("data", (c: Buffer) => chunks.push(c));
      req.on("end", () => {
        const body = Buffer.concat(chunks).toString("utf8");
        // Small async work window simulating an in-flight run.
        setTimeout(() => {
          res.writeHead(200, { "content-type": "application/json" });
          res.end(JSON.stringify({ ok: true, revision, echo: body }));
        }, 15);
      });
      return;
    }
    res.writeHead(404);
    res.end();
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const port = (server.address() as net.AddressInfo).port;
  const close = async () => {
    server.closeAllConnections();
    if (server.listening) await new Promise<void>((resolve) => server.close(() => resolve()));
  };
  cleanups.push(close);
  return {
    port,
    revision,
    setDraining: (on) => { draining = on; },
    setStopping: (on) => { stopping = on; },
    close
  };
}

function httpPost(agent: http.Agent, port: number, path: string, body: string): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const req = http.request({
      host: "127.0.0.1",
      port,
      path,
      method: "POST",
      agent,
      headers: {
        "content-type": "application/json",
        "content-length": Buffer.byteLength(body)
      }
    }, (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (c: Buffer) => chunks.push(c));
      res.on("end", () => resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString("utf8") }));
    });
    req.on("error", reject);
    req.end(body);
  });
}

function httpGet(agent: http.Agent, port: number, path: string): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: "127.0.0.1", port, path, method: "GET", agent }, (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (c: Buffer) => chunks.push(c));
      res.on("end", () => resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString("utf8") }));
    });
    req.on("error", reject);
    req.end();
  });
}

describe("local front zero-downtime cutover probe", () => {
  it("sees 0 failures on pooled keep-alive HTTP probes across consecutive deploy/rollback/scale cutovers", async () => {
    const dir = fs.mkdtempSync(join(tmpdir(), "omega-front-zdt-"));
    cleanups.push(() => fs.rmSync(dir, { recursive: true, force: true }));
    const targetPath = join(dir, "target");
    const writeTarget = (generation: number, port: number) => {
      const tmp = `${targetPath}.${generation}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify({ generation, host: "127.0.0.1", port }));
      fs.renameSync(tmp, targetPath);
    };

    const r1 = await startManagedStub(1);
    const r2 = await startManagedStub(2);
    const r3 = await startManagedStub(3);
    writeTarget(1, r1.port);

    let frontServer!: net.Server;
    const patched = FRONT_FORWARDER_SCRIPT.replaceAll(JSON.stringify(FRONT_TARGET_PATH), JSON.stringify(targetPath));
    runInNewContext(patched, {
      require: (name: string) => {
        if (name === "node:fs") return fs;
        if (name === "node:net") {
          return {
            connect: net.connect,
            createServer: (opts: net.ServerOpts, listener: (s: net.Socket) => void) => {
              frontServer = net.createServer(opts, listener);
              return {
                listen: () => {
                  frontServer.listen(0, "127.0.0.1");
                  return frontServer;
                }
              };
            }
          };
        }
        throw new Error(`Unexpected module ${name}`);
      },
      Buffer
    });
    await once(frontServer, "listening");
    cleanups.push(async () => {
      frontServer.closeAllConnections?.();
      if (frontServer.listening) await new Promise<void>((resolve) => frontServer.close(() => resolve()));
    });
    const frontPort = (frontServer.address() as net.AddressInfo).port;

    const agent = new http.Agent({ keepAlive: true, maxSockets: 6 });
    cleanups.push(() => agent.destroy());

    let stopProbe = false;
    const results: Array<{ kind: "run" | "health"; status: number; revision?: number; error?: string }> = [];

    const runLoop = async (worker: number) => {
      let seq = 0;
      while (!stopProbe) {
        seq += 1;
        try {
          const payload = JSON.stringify({ worker, seq });
          const res = await httpPost(agent, frontPort, "/studio/v1/runs/wait", payload);
          const parsed = JSON.parse(res.body) as { revision?: number; echo?: string };
          expect(parsed.echo).toBe(payload);
          results.push({ kind: "run", status: res.status, revision: parsed.revision });
        } catch (err) {
          results.push({ kind: "run", status: 0, error: String(err) });
        }
        await new Promise((r) => setTimeout(r, 20));
      }
    };

    const healthLoop = async () => {
      while (!stopProbe) {
        try {
          const res = await httpGet(agent, frontPort, "/health");
          const parsed = JSON.parse(res.body) as { revision?: number };
          results.push({ kind: "health", status: res.status, revision: parsed.revision });
        } catch (err) {
          results.push({ kind: "health", status: 0, error: String(err) });
        }
        await new Promise((r) => setTimeout(r, 20));
      }
    };

    const probes = [runLoop(1), runLoop(2), runLoop(3), healthLoop()];
    await new Promise((r) => setTimeout(r, 120));

    // Cutover 1 (r1 -> r2, e.g. deploy/scale): r1 drains BEFORE target flips, then target flips, then r1 stops.
    r1.setDraining(true);
    await new Promise((r) => setTimeout(r, 120));
    writeTarget(2, r2.port);
    r1.setStopping(true);
    await new Promise((r) => setTimeout(r, 320));

    // Cutover 2 (r2 -> r3, e.g. rollback): r2 drains BEFORE target flips, then target flips, then r2 stops.
    r2.setDraining(true);
    await new Promise((r) => setTimeout(r, 120));
    writeTarget(3, r3.port);
    r2.setStopping(true);
    await new Promise((r) => setTimeout(r, 320));

    stopProbe = true;
    await Promise.all(probes);

    expect(results.length).toBeGreaterThanOrEqual(35);
    const failures = results.filter((r) => r.status !== 200 || r.error !== undefined);
    expect(failures).toEqual([]);
    expect(new Set(results.filter((r) => r.kind === "run").map((r) => r.revision))).toEqual(new Set([1, 2, 3]));
  }, 15_000);
});
