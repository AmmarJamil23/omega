import { EventEmitter } from "node:events";
import { createServer, type IncomingHttpHeaders, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it, vi } from "vitest";
import { sandboxCommand } from "./sandbox-command.js";
import {
  buildChannelWebSocketUrl,
  type ChannelSocketLike,
  ClientFrame,
  DEFAULT_STDIN_WINDOW_BYTES,
  decodeChannelFrame,
  encodeChannelFrame,
  encodeWindowGrant,
  parseChannelTokenResponse,
  runSandboxShell,
  SANDBOX_CHANNEL_SUBPROTOCOL,
  SANDBOX_CHANNEL_TOKEN_PREFIX,
  SANDBOX_CHANNEL_TRANSPORT_KIND,
  ServerFrame,
} from "./sandbox-shell.js";

const servers: Server[] = [];
afterEach(async () => {
  await Promise.all(
    servers.splice(0).map(
      (server) =>
        new Promise<void>((resolve) => {
          server.close(() => resolve());
        }),
    ),
  );
});

const ALLOWED_EXEC_KEYS = new Set(["argv", "cwd", "env", "timeoutSeconds"]);

function makeNestedTokenReply(
  sandboxId: string,
  url: string,
  token = "sct_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
  limits = {
    maxPayloadBytes: 65536,
    outputWindowBytes: 262144,
    stdinWindowBytes: DEFAULT_STDIN_WINDOW_BYTES,
    maxStreams: 8,
  },
) {
  return {
    schemaVersion: "omega-workspace-sandboxes/v2",
    channel: {
      token,
      sandboxId,
      url,
      transport: {
        kind: SANDBOX_CHANNEL_TRANSPORT_KIND,
        protocols: [SANDBOX_CHANNEL_SUBPROTOCOL, `${SANDBOX_CHANNEL_TOKEN_PREFIX}${token}`],
      },
      expiresAt: "2026-12-19T15:00:00.000Z",
      ttlSeconds: 60,
      limits,
    },
  };
}

function encodeServerWindow(stream: number, credit: number): Uint8Array {
  const payload = new Uint8Array(4);
  new DataView(payload.buffer).setUint32(0, credit >>> 0, false);
  return encodeChannelFrame(ServerFrame.window, stream, payload);
}

/**
 * Strict fake matching the real sandbox channel server (`omega.channel.v1`):
 * - Rejects unknown frame types (including removed resize `0x06`) with `ServerFrame.error` (`validation`).
 * - Rejects `exec` frames containing any key outside `{ argv, cwd, env, timeoutSeconds }` (e.g. `pty`).
 * - Enforces the server's `stdinWindowBytes` (default 32 KiB) flow-control window and fails on overflow.
 */
class StrictFakeChannelServer extends EventEmitter implements ChannelSocketLike {
  binaryType = "arraybuffer";
  readyState = 0;
  readonly sent: Uint8Array[] = [];
  readonly closed: Array<{ code?: number; reason?: string }> = [];
  readonly stdinChunks: Uint8Array[] = [];
  stdinOutstanding = 0;
  maxStdinOutstandingSeen = 0;
  stdinEofReceived = false;
  execPayload: Record<string, unknown> | undefined;
  readonly stdinWindowBytes: number;
  readonly autoGrantStdin: boolean;

  constructor(opts: { stdinWindowBytes?: number; autoGrantStdin?: boolean } = {}) {
    super();
    this.stdinWindowBytes = opts.stdinWindowBytes ?? DEFAULT_STDIN_WINDOW_BYTES;
    this.autoGrantStdin = opts.autoGrantStdin ?? false;
  }

  send(data: Uint8Array | ArrayBuffer): void {
    const raw = data instanceof Uint8Array ? data : new Uint8Array(data);
    this.sent.push(raw);
    const frame = decodeChannelFrame(raw);

    if (frame.type === ClientFrame.exec) {
      const parsed = JSON.parse(new TextDecoder().decode(frame.payload)) as Record<string, unknown>;
      const extraKeys = Object.keys(parsed).filter((k) => !ALLOWED_EXEC_KEYS.has(k));
      if (extraKeys.length > 0) {
        this.emitServerJson(ServerFrame.error, frame.stream, {
          code: "validation",
          message: `The exec frame has no field "${extraKeys[0]}": it takes argv, cwd, env and timeoutSeconds.`,
        });
        return;
      }
      this.execPayload = parsed;
      this.emitServerJson(ServerFrame.started, frame.stream, {
        execId: "exec_1",
        outputWindowBytes: 262144,
        stdinWindowBytes: this.stdinWindowBytes,
      });
      return;
    }

    if (frame.type === ClientFrame.stdin) {
      if (this.stdinOutstanding + frame.payload.byteLength > this.stdinWindowBytes) {
        this.emitServerJson(ServerFrame.error, frame.stream, {
          code: "validation",
          message: "Stdin sent beyond the window the server granted.",
          detail: { reason: "flow_control" },
        });
        return;
      }
      this.stdinOutstanding += frame.payload.byteLength;
      if (this.stdinOutstanding > this.maxStdinOutstandingSeen) {
        this.maxStdinOutstandingSeen = this.stdinOutstanding;
      }
      this.stdinChunks.push(new Uint8Array(frame.payload));
      if (this.autoGrantStdin) {
        this.grantStdin(frame.stream, frame.payload.byteLength);
      }
      return;
    }

    if (frame.type === ClientFrame.stdinEof) {
      this.stdinEofReceived = true;
      return;
    }

    if (frame.type === ClientFrame.window || frame.type === ClientFrame.cancel) {
      return;
    }

    this.emitServerJson(ServerFrame.error, frame.stream, {
      code: "validation",
      message: "Unknown frame type.",
    });
  }

  grantStdin(stream: number, bytes: number): void {
    this.stdinOutstanding = Math.max(0, this.stdinOutstanding - bytes);
    this.emit("message", { data: encodeServerWindow(stream, bytes) });
  }

  close(code?: number, reason?: string): void {
    this.readyState = 3;
    this.closed.push({
      ...(code !== undefined ? { code } : {}),
      ...(reason !== undefined ? { reason } : {}),
    });
  }

  addEventListener(type: string, listener: (event: unknown) => void): void {
    this.on(type, listener);
  }

  emitOpen(sandboxId = "sbx-99"): void {
    this.readyState = 1;
    this.emit("open", {});
    this.emitServerJson(ServerFrame.hello, 0, {
      protocol: SANDBOX_CHANNEL_SUBPROTOCOL,
      sandboxId,
      maxPayloadBytes: 65536,
      outputWindowBytes: 262144,
      stdinWindowBytes: this.stdinWindowBytes,
      maxStreams: 8,
    });
  }

  emitServerFrame(type: number, stream: number, payload: Uint8Array): void {
    this.emit("message", { data: encodeChannelFrame(type, stream, payload) });
  }

  emitServerJson(type: number, stream: number, value: unknown): void {
    this.emitServerFrame(type, stream, new TextEncoder().encode(JSON.stringify(value)));
  }
}

class ControllableStdin extends EventEmitter {
  pauseCount = 0;
  resumeCount = 0;
  paused = false;

  pause(): this {
    this.paused = true;
    this.pauseCount += 1;
    return this;
  }

  resume(): this {
    this.paused = false;
    this.resumeCount += 1;
    return this;
  }
}

describe("sandbox-shell protocol and runner", () => {
  it("encodes and decodes binary channel frames and output window grants without resize 0x06", () => {
    const payload = new TextEncoder().encode("hello");
    const encoded = encodeChannelFrame(ClientFrame.stdin, 7, payload);
    const decoded = decodeChannelFrame(encoded);
    expect(decoded.type).toBe(ClientFrame.stdin);
    expect(decoded.stream).toBe(7);
    expect(new TextDecoder().decode(decoded.payload)).toBe("hello");

    const win = decodeChannelFrame(encodeWindowGrant(1, 4096));
    expect(win.type).toBe(ClientFrame.window);
    expect(new DataView(win.payload.buffer, win.payload.byteOffset).getUint32(0, false)).toBe(4096);

    expect(Object.keys(ClientFrame).sort()).toEqual([
      "cancel",
      "exec",
      "stdin",
      "stdinEof",
      "window",
    ]);
  });

  it("parses the real nested channel token payload and rejects legacy top-level token payloads", () => {
    const valid = parseChannelTokenResponse(
      makeNestedTokenReply(
        "sbx-1",
        "wss://console.example.com/workspace/sandboxes/sbx-1/channel",
        "sct_token_abc",
      ),
    );
    expect(valid).toEqual({
      token: "sct_token_abc",
      url: "wss://console.example.com/workspace/sandboxes/sbx-1/channel",
      protocols: [SANDBOX_CHANNEL_SUBPROTOCOL, `${SANDBOX_CHANNEL_TOKEN_PREFIX}sct_token_abc`],
      stdinWindowBytes: DEFAULT_STDIN_WINDOW_BYTES,
      maxPayloadBytes: 65536,
    });

    expect(() =>
      parseChannelTokenResponse({
        token: "tok_top_level_only",
        url: "/workspace/sandboxes/sbx-1/channel",
      }),
    ).toThrow(/channel/i);

    expect(() =>
      parseChannelTokenResponse({
        schemaVersion: "omega-workspace-sandboxes/v2",
        channel: {
          token: "sct_abc",
          url: "wss://console.example.com/workspace/sandboxes/sbx-1/channel",
          transport: { kind: SANDBOX_CHANNEL_TRANSPORT_KIND, protocols: ["omega.channel.v1"] },
        },
      }),
    ).toThrow(/protocols/i);

    expect(() =>
      parseChannelTokenResponse({
        schemaVersion: "omega-workspace-sandboxes/v2",
        channel: {
          token: "sct_abc",
          url: "wss://console.example.com/workspace/sandboxes/sbx-1/channel",
          transport: {
            kind: SANDBOX_CHANNEL_TRANSPORT_KIND,
            protocols: ["omega.channel.v1", "omega.token.wrong"],
          },
        },
      }),
    ).toThrow(/subprotocol/i);
  });

  it("pins minted WebSocket URLs to the base origin and wss: (allowing ws: only for matching loopback)", () => {
    expect(
      buildChannelWebSocketUrl(
        "https://console.example.com",
        "sbx-1",
        "wss://console.example.com/workspace/sandboxes/sbx-1/channel",
      ),
    ).toBe("wss://console.example.com/workspace/sandboxes/sbx-1/channel");

    expect(
      buildChannelWebSocketUrl(
        "https://console.example.com:8443/prefix",
        "sbx-1",
        "wss://console.example.com:8443/workspace/sandboxes/sbx-1/channel",
      ),
    ).toBe("wss://console.example.com:8443/workspace/sandboxes/sbx-1/channel");

    expect(
      buildChannelWebSocketUrl(
        "http://127.0.0.1:8787",
        "sbx-1",
        "ws://127.0.0.1:8787/workspace/sandboxes/sbx-1/channel",
      ),
    ).toBe("ws://127.0.0.1:8787/workspace/sandboxes/sbx-1/channel");

    expect(
      buildChannelWebSocketUrl(
        "http://[::1]:8787",
        "sbx-1",
        "ws://[::1]:8787/workspace/sandboxes/sbx-1/channel",
      ),
    ).toBe("ws://[::1]:8787/workspace/sandboxes/sbx-1/channel");

    // Reject cross-origin host
    expect(() =>
      buildChannelWebSocketUrl(
        "https://console.example.com",
        "sbx-1",
        "wss://evil.example.com/workspace/sandboxes/sbx-1/channel",
      ),
    ).toThrow(/origin/i);

    // Reject cross-origin port
    expect(() =>
      buildChannelWebSocketUrl(
        "https://console.example.com",
        "sbx-1",
        "wss://console.example.com:9443/workspace/sandboxes/sbx-1/channel",
      ),
    ).toThrow(/origin/i);

    // Reject protocol-relative host swap
    expect(() =>
      buildChannelWebSocketUrl(
        "https://console.example.com",
        "sbx-1",
        "//evil.example.com/workspace/sandboxes/sbx-1/channel",
      ),
    ).toThrow(/protocol-relative/i);

    // Reject https: -> ws: downgrade (remote and loopback)
    expect(() =>
      buildChannelWebSocketUrl(
        "https://console.example.com",
        "sbx-1",
        "ws://console.example.com/workspace/sandboxes/sbx-1/channel",
      ),
    ).toThrow(/protocol/i);
    expect(() =>
      buildChannelWebSocketUrl(
        "https://127.0.0.1:8443",
        "sbx-1",
        "ws://127.0.0.1:8443/workspace/sandboxes/sbx-1/channel",
      ),
    ).toThrow(/protocol/i);

    // Reject non-loopback http: base
    expect(() =>
      buildChannelWebSocketUrl(
        "http://console.example.com",
        "sbx-1",
        "ws://console.example.com/workspace/sandboxes/sbx-1/channel",
      ),
    ).toThrow(/HTTPS/i);

    // Reject loopback host mismatch
    expect(() =>
      buildChannelWebSocketUrl(
        "http://127.0.0.1:8787",
        "sbx-1",
        "ws://localhost:8787/workspace/sandboxes/sbx-1/channel",
      ),
    ).toThrow(/origin/i);

    // Reject query strings and embedded credentials in minted URL
    expect(() =>
      buildChannelWebSocketUrl(
        "https://console.example.com",
        "sbx-1",
        "wss://console.example.com/workspace/sandboxes/sbx-1/channel?token=leak",
      ),
    ).toThrow(/query/i);
    expect(() =>
      buildChannelWebSocketUrl(
        "https://console.example.com",
        "sbx-1",
        "wss://user:pass@console.example.com/workspace/sandboxes/sbx-1/channel",
      ),
    ).toThrow(/credentials/i);
  });

  it("mints nested channel token, sends strict streaming exec (no pty), relays I/O, and returns remote exit code", async () => {
    const fakeWs = new StrictFakeChannelServer({ autoGrantStdin: true });
    let seenUrl = "";
    let seenProtocols: readonly string[] = [];
    let seenOrigin = "";
    const token = "sct_real_nested_token_1234567890";
    const mintedUrl = "wss://sandbox.example.com/workspace/sandboxes/sbx-99/channel";
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify(makeNestedTokenReply("sbx-99", mintedUrl, token)), {
        status: 201,
        headers: { "content-type": "application/json" },
      }),
    );
    const stdoutChunks: string[] = [];
    const stderrChunks: string[] = [];
    const fakeStdin = new ControllableStdin();

    const promise = runSandboxShell({
      id: "sbx-99",
      base: "https://sandbox.example.com",
      headers: {
        Authorization: "Bearer key_123",
        "x-omega-workspace": "ws_1",
        "X-Workspace-Id": "ws_1",
      },
      cmd: "echo hi",
      cwd: "/workspace",
      fetchImpl: fetchMock as unknown as typeof fetch,
      webSocketFactory: (url, protocols, origin) => {
        seenUrl = url;
        seenProtocols = protocols;
        seenOrigin = origin;
        queueMicrotask(() => {
          fakeWs.emitOpen("sbx-99");
          fakeStdin.emit("data", Buffer.from("ls\n"));
          fakeStdin.emit("end");
          fakeWs.emitServerFrame(ServerFrame.stdout, 1, new TextEncoder().encode("hi\n"));
          fakeWs.emitServerFrame(ServerFrame.stderr, 1, new TextEncoder().encode("warn\n"));
          fakeWs.emitServerJson(ServerFrame.exit, 1, {
            exitCode: 0,
            timedOut: false,
            cancelled: false,
            durationMs: 42,
            stdoutBytes: 3,
            stderrBytes: 5,
          });
        });
        return fakeWs;
      },
      writeStdout: (c) =>
        stdoutChunks.push(typeof c === "string" ? c : new TextDecoder().decode(c)),
      writeStderr: (c) =>
        stderrChunks.push(typeof c === "string" ? c : new TextDecoder().decode(c)),
      stdin: fakeStdin as unknown as NodeJS.ReadableStream,
    });

    const res = await promise;
    expect(res).toEqual({ exitCode: 0, durationMs: 42 });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0]?.[0]).toBe(
      "https://sandbox.example.com/workspace/sandboxes/sbx-99/channel/token",
    );
    expect(seenUrl).toBe(mintedUrl);
    expect(seenOrigin).toBe("https://sandbox.example.com");
    expect(seenProtocols).toEqual([
      SANDBOX_CHANNEL_SUBPROTOCOL,
      `${SANDBOX_CHANNEL_TOKEN_PREFIX}${token}`,
    ]);

    expect(fakeWs.execPayload).toEqual({
      argv: ["/bin/sh", "-lc", "echo hi"],
      cwd: "/workspace",
    });
    expect("pty" in (fakeWs.execPayload ?? {})).toBe(false);
    expect(fakeWs.stdinEofReceived).toBe(true);
    expect(stdoutChunks.join("")).toBe("hi\n");
    expect(stderrChunks.join("")).toBe("warn\n");
    expect(fakeStdin.paused).toBe(true);
  });

  it("honors the 32 KiB server stdin window, pauses/buffers excess stdin, and flushes on ServerFrame.window", async () => {
    const fakeWs = new StrictFakeChannelServer({
      stdinWindowBytes: DEFAULT_STDIN_WINDOW_BYTES,
      autoGrantStdin: false,
    });
    const mintedUrl = "wss://sandbox.example.com/workspace/sandboxes/sbx-win/channel";
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify(makeNestedTokenReply("sbx-win", mintedUrl)), {
        status: 201,
        headers: { "content-type": "application/json" },
      }),
    );
    const fakeStdin = new ControllableStdin();
    // 80 KiB payload (> 2.5x the 32 KiB stdin window)
    const totalBytes = 80 * 1024;
    const bigInput = new Uint8Array(totalBytes);
    for (let i = 0; i < totalBytes; i += 1) {
      bigInput[i] = i & 0xff;
    }

    const promise = runSandboxShell({
      id: "sbx-win",
      base: "https://sandbox.example.com",
      headers: { Authorization: "Bearer key_123" },
      cmd: "cat",
      fetchImpl: fetchMock as unknown as typeof fetch,
      webSocketFactory: () => {
        queueMicrotask(() => {
          fakeWs.emitOpen("sbx-win");
          // Emit 80 KiB + EOF in one burst; client must NOT exceed 32 KiB outstanding!
          fakeStdin.emit("data", Buffer.from(bigInput));
          fakeStdin.emit("end");

          expect(fakeWs.stdinOutstanding).toBe(DEFAULT_STDIN_WINDOW_BYTES);
          expect(fakeStdin.paused).toBe(true);
          expect(fakeWs.stdinEofReceived).toBe(false);

          // Grant 32 KiB -> client sends next 32 KiB (64 KiB total), still no EOF
          fakeWs.grantStdin(1, 32 * 1024);
          expect(fakeWs.stdinOutstanding).toBe(DEFAULT_STDIN_WINDOW_BYTES);
          expect(fakeWs.stdinEofReceived).toBe(false);

          // Grant 16 KiB -> client sends remaining 16 KiB (80 KiB total) and then stdinEof
          fakeWs.grantStdin(1, 16 * 1024);
          expect(fakeWs.stdinOutstanding).toBe(32 * 1024);
          expect(fakeWs.stdinEofReceived).toBe(true);

          fakeWs.emitServerJson(ServerFrame.exit, 1, {
            exitCode: 0,
            timedOut: false,
            cancelled: false,
            durationMs: 12,
            stdoutBytes: 0,
            stderrBytes: 0,
          });
        });
        return fakeWs;
      },
      writeStdout: () => {},
      writeStderr: () => {},
      stdin: fakeStdin as unknown as NodeJS.ReadableStream,
    });

    const res = await promise;
    expect(res.exitCode).toBe(0);
    expect(fakeWs.maxStdinOutstandingSeen).toBe(DEFAULT_STDIN_WINDOW_BYTES);
    const received = Buffer.concat(fakeWs.stdinChunks);
    expect(received.byteLength).toBe(totalBytes);
    expect(Buffer.compare(received, Buffer.from(bigInput))).toBe(0);
  });

  it("maps missing or null exitCode on ServerFrame.exit to non-zero exit code 1", async () => {
    const fakeWs = new StrictFakeChannelServer();
    const mintedUrl = "wss://sandbox.example.com/workspace/sandboxes/sbx-sig/channel";
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify(makeNestedTokenReply("sbx-sig", mintedUrl)), {
        status: 201,
        headers: { "content-type": "application/json" },
      }),
    );

    const res = await runSandboxShell({
      id: "sbx-sig",
      base: "https://sandbox.example.com",
      headers: { Authorization: "Bearer key_123" },
      cmd: "sleep 60",
      fetchImpl: fetchMock as unknown as typeof fetch,
      webSocketFactory: () => {
        queueMicrotask(() => {
          fakeWs.emitOpen("sbx-sig");
          fakeWs.emitServerJson(ServerFrame.exit, 1, {
            exitCode: null,
            signal: "SIGTERM",
            timedOut: false,
            cancelled: true,
            durationMs: 50,
          });
        });
        return fakeWs;
      },
      writeStdout: () => {},
      writeStderr: () => {},
      stdin: null,
    });

    expect(res).toEqual({ exitCode: 1, signal: "SIGTERM", durationMs: 50 });
  });

  it("sends authHeaders(config) including x-omega-workspace and x-omega-org to direct sandbox base URL", async () => {
    let seenPath = "";
    let seenHeaders: IncomingHttpHeaders | undefined;
    const server = createServer((req, res) => {
      seenPath = req.url ?? "";
      seenHeaders = req.headers;
      // Refuse after capturing headers so we test the real sandboxCommand -> authHeaders(config) HTTP request
      res.writeHead(403, { "content-type": "application/json" });
      res.end(JSON.stringify({ code: "role_forbidden", message: "forbidden" }));
    });
    servers.push(server);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address() as AddressInfo;
    const directSandboxUrl = `http://127.0.0.1:${port}`;

    const out: string[] = [];
    const code = await sandboxCommand(["shell", "sbx-ws-check", "--cmd", "echo hi"], {
      env: {
        FUTUREAGI_OMEGA_API_KEY: "key_live_123",
        OMEGA_SANDBOX_API_URL: directSandboxUrl,
        OMEGA_WORKSPACE_ID: "ws_alpha",
        OMEGA_ORG_ID: "org_beta",
      },
      stdout: (s) => out.push(s),
      stdin: null,
    });

    expect(code).toBe(1);
    expect(seenPath).toBe("/workspace/sandboxes/sbx-ws-check/channel/token");
    expect(seenHeaders?.authorization).toBe("Bearer key_live_123");
    expect(seenHeaders?.["x-omega-workspace"]).toBe("ws_alpha");
    expect(seenHeaders?.["x-workspace-id"]).toBe("ws_alpha");
    expect(seenHeaders?.["x-omega-org"]).toBe("org_beta");
    expect(seenHeaders?.["x-organization-id"]).toBe("org_beta");
    expect(seenHeaders?.["x-omega-workspace-id"]).toBeUndefined();
    expect(seenHeaders?.["x-omega-org-id"]).toBeUndefined();
  });

  it("validates CLI usage for `omega sandbox shell` (missing ID / non-omega provider)", async () => {
    const out: string[] = [];
    const err: string[] = [];
    const codeMissing = await sandboxCommand(["shell"], {
      env: { FUTUREAGI_OMEGA_API_KEY: "key", OMEGA_BASE_URL: "https://api.example.com" },
      stdout: (s) => out.push(s),
      stderr: (s) => err.push(s),
      stdin: null,
    });
    expect(codeMissing).toBe(2);

    const captured: string[] = [];
    const codeNonOmega = await sandboxCommand(["shell", "sbx-1", "--provider", "e2b"], {
      env: { E2B_API_KEY: "e2b_key" },
      stdout: (s) => captured.push(s),
      stderr: (s) => captured.push(s),
      stdin: null,
    });
    expect(codeNonOmega).toBe(2);
    expect(captured.join("")).toContain("--provider omega");
  });
});
