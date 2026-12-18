import { EventEmitter } from "node:events";
import { describe, expect, it, vi } from "vitest";
import {
  buildChannelWebSocketUrl,
  type ChannelSocketLike,
  ClientFrame,
  decodeChannelFrame,
  encodeChannelFrame,
  encodeResizeFrame,
  encodeWindowGrant,
  runSandboxShell,
  SANDBOX_CHANNEL_SUBPROTOCOL,
  SANDBOX_CHANNEL_TOKEN_PREFIX,
  ServerFrame,
} from "./sandbox-shell.js";
import { sandboxCommand } from "./sandbox-command.js";

class FakeChannelWebSocket extends EventEmitter implements ChannelSocketLike {
  binaryType = "arraybuffer";
  readyState = 0;
  readonly sent: Uint8Array[] = [];
  readonly closed: Array<{ code?: number; reason?: string }> = [];

  send(data: Uint8Array | ArrayBuffer): void {
    this.sent.push(data instanceof Uint8Array ? data : new Uint8Array(data));
  }

  close(code?: number, reason?: string): void {
    this.readyState = 3;
    this.closed.push({ code, reason });
  }

  addEventListener(type: string, listener: (event: unknown) => void): void {
    this.on(type, listener);
  }

  emitOpen(): void {
    this.readyState = 1;
    this.emit("open", {});
  }

  emitServerFrame(type: number, stream: number, payload: Uint8Array): void {
    this.emit("message", { data: encodeChannelFrame(type, stream, payload) });
  }
}

describe("sandbox-shell protocol and runner", () => {
  it("encodes and decodes binary channel frames, window grants, and resize frames", () => {
    const payload = new TextEncoder().encode("hello");
    const encoded = encodeChannelFrame(ClientFrame.stdin, 7, payload);
    const decoded = decodeChannelFrame(encoded);
    expect(decoded.type).toBe(ClientFrame.stdin);
    expect(decoded.stream).toBe(7);
    expect(new TextDecoder().decode(decoded.payload)).toBe("hello");

    const win = decodeChannelFrame(encodeWindowGrant(1, 4096));
    expect(win.type).toBe(ClientFrame.window);
    expect(new DataView(win.payload.buffer, win.payload.byteOffset).getUint32(0, false)).toBe(4096);

    const rsz = decodeChannelFrame(encodeResizeFrame(1, 120, 40));
    expect(rsz.type).toBe(ClientFrame.resize);
    const rView = new DataView(rsz.payload.buffer, rsz.payload.byteOffset);
    expect(rView.getUint16(0, false)).toBe(120);
    expect(rView.getUint16(2, false)).toBe(40);
  });

  it("builds ws/wss channel URLs cleanly from base URL or minted relative URL", () => {
    expect(buildChannelWebSocketUrl("https://api.example.com/omega", "sbx-1")).toBe(
      "wss://api.example.com/omega/workspace/sandboxes/sbx-1/channel",
    );
    expect(
      buildChannelWebSocketUrl(
        "http://127.0.0.1:8787",
        "sbx-1",
        "/workspace/sandboxes/sbx-1/channel",
      ),
    ).toBe("ws://127.0.0.1:8787/workspace/sandboxes/sbx-1/channel");
  });

  it("mints channel token, negotiates subprotocols, relays PTY I/O, and returns remote exit code", async () => {
    const fakeWs = new FakeChannelWebSocket();
    let seenUrl = "";
    let seenProtocols: readonly string[] = [];
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          token: "tok_secret_123",
          url: "/workspace/sandboxes/sbx-99/channel",
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      ),
    );
    const stdoutChunks: string[] = [];
    const stderrChunks: string[] = [];
    const fakeStdin = new EventEmitter() as unknown as NodeJS.ReadableStream;

    const promise = runSandboxShell({
      id: "sbx-99",
      base: "https://api.futureagi.com",
      headers: { authorization: "Bearer key_123" },
      cmd: "echo hi",
      cwd: "/workspace",
      cols: 100,
      rows: 30,
      fetchImpl: fetchMock as unknown as typeof fetch,
      webSocketFactory: (url, protocols) => {
        seenUrl = url;
        seenProtocols = protocols;
        queueMicrotask(() => {
          fakeWs.emitOpen();
          fakeStdin.emit("data", Buffer.from("ls\n"));
          fakeWs.emitServerFrame(ServerFrame.stdout, 1, new TextEncoder().encode("hi\n"));
          fakeWs.emitServerFrame(ServerFrame.stderr, 1, new TextEncoder().encode("warn\n"));
          fakeWs.emitServerFrame(
            ServerFrame.exit,
            1,
            new TextEncoder().encode(JSON.stringify({ exitCode: 0, durationMs: 42 })),
          );
        });
        return fakeWs;
      },
      writeStdout: (c) =>
        stdoutChunks.push(typeof c === "string" ? c : new TextDecoder().decode(c)),
      writeStderr: (c) =>
        stderrChunks.push(typeof c === "string" ? c : new TextDecoder().decode(c)),
      stdin: fakeStdin,
    });

    const res = await promise;
    expect(res).toEqual({ exitCode: 0, durationMs: 42 });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0]?.[0]).toBe(
      "https://api.futureagi.com/workspace/sandboxes/sbx-99/channel/token",
    );
    expect(seenUrl).toBe("wss://api.futureagi.com/workspace/sandboxes/sbx-99/channel");
    expect(seenProtocols).toEqual([
      SANDBOX_CHANNEL_SUBPROTOCOL,
      `${SANDBOX_CHANNEL_TOKEN_PREFIX}tok_secret_123`,
    ]);

    const firstFrame = decodeChannelFrame(fakeWs.sent[0]!);
    expect(firstFrame.type).toBe(ClientFrame.exec);
    expect(JSON.parse(new TextDecoder().decode(firstFrame.payload))).toEqual({
      argv: ["/bin/sh", "-lc", "echo hi"],
      cwd: "/workspace",
      pty: { cols: 100, rows: 30, term: "xterm-256color" },
    });
    expect(stdoutChunks.join("")).toBe("hi\n");
    expect(stderrChunks.join("")).toBe("warn\n");
  });

  it("validates CLI usage for `omega sandbox shell` (missing ID / non-omega provider)", async () => {
    const out: string[] = [];
    const err: string[] = [];
    const codeMissing = await sandboxCommand(["shell"], {
      env: { FUTUREAGI_OMEGA_API_KEY: "key", OMEGA_BASE_URL: "https://api.example.com" },
      stdout: (s) => out.push(s),
      stderr: (s) => err.push(s),
    });
    expect(codeMissing).toBe(2);

    const captured: string[] = [];
    const codeNonOmega = await sandboxCommand(["shell", "sbx-1", "--provider", "e2b"], {
      env: { E2B_API_KEY: "e2b_key" },
      stdout: (s) => captured.push(s),
      stderr: (s) => captured.push(s),
    });
    expect(codeNonOmega).toBe(2);
    expect(captured.join("")).toContain("--provider omega");
  });
});
