/**
 * Interactive PTY/WebSocket shell client for Omega hosted sandboxes (`omega sandbox shell <id>`).
 *
 * Implements the `omega.channel.v1` binary frame protocol over WebSocket:
 *   1. Mint a short-lived single-use data token via `POST /workspace/sandboxes/{id}/channel/token`.
 *   2. Connect to `GET /workspace/sandboxes/{id}/channel` with subprotocols
 *      `["omega.channel.v1", "omega.token.<token>"]`.
 *   3. Open stream 1 with `ClientFrame.exec` carrying PTY geometry (`cols`, `rows`, `term`),
 *      bridge stdin/stdout/stderr/resize frames, and exit with the remote exit code.
 */

export const SANDBOX_CHANNEL_SUBPROTOCOL = "omega.channel.v1";
export const SANDBOX_CHANNEL_TOKEN_PREFIX = "omega.token.";
export const CHANNEL_HEADER_BYTES = 5;
export const DEFAULT_PTY_COLS = 80;
export const DEFAULT_PTY_ROWS = 24;
export const DEFAULT_PTY_TERM = "xterm-256color";

export const ClientFrame = {
  exec: 0x01,
  stdin: 0x02,
  stdinEof: 0x03,
  window: 0x04,
  cancel: 0x05,
  resize: 0x06,
} as const;

export const ServerFrame = {
  hello: 0x80,
  stdout: 0x81,
  stderr: 0x82,
  exit: 0x83,
  error: 0x84,
  window: 0x85,
  started: 0x86,
} as const;

export interface ChannelFrame {
  readonly type: number;
  readonly stream: number;
  readonly payload: Uint8Array;
}

export interface ChannelSocketLike {
  binaryType: string;
  readonly readyState: number;
  send(data: Uint8Array | ArrayBuffer): void;
  close(code?: number, reason?: string): void;
  addEventListener(type: string, listener: (event: unknown) => void): void;
}

export type ChannelWebSocketFactory = (
  url: string,
  protocols: readonly string[],
) => ChannelSocketLike;

export interface SandboxShellOptions {
  readonly id: string;
  readonly base: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly cmd?: string;
  readonly cwd?: string;
  readonly cols?: number;
  readonly rows?: number;
  readonly term?: string;
  readonly timeoutMs?: number;
  readonly jsonOut?: boolean;
  readonly fetchImpl?: typeof fetch;
  readonly webSocketFactory?: ChannelWebSocketFactory;
  readonly writeStdout: (chunk: string | Uint8Array) => void;
  readonly writeStderr: (chunk: string | Uint8Array) => void;
  readonly stdin?: NodeJS.ReadableStream | null;
}

export interface SandboxShellResult {
  readonly exitCode: number;
  readonly signal?: string;
  readonly durationMs?: number;
}

export function encodeChannelFrame(
  type: number,
  stream: number,
  payload: Uint8Array = new Uint8Array(0),
): Uint8Array {
  const out = new Uint8Array(CHANNEL_HEADER_BYTES + payload.byteLength);
  const view = new DataView(out.buffer, out.byteOffset, out.byteLength);
  view.setUint8(0, type);
  view.setUint32(1, stream, false);
  out.set(payload, CHANNEL_HEADER_BYTES);
  return out;
}

export function decodeChannelFrame(data: Uint8Array): ChannelFrame {
  if (data.byteLength < CHANNEL_HEADER_BYTES) {
    throw new Error("Sandbox channel frame shorter than 5-byte header.");
  }
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  return {
    type: view.getUint8(0),
    stream: view.getUint32(1, false),
    payload: data.subarray(CHANNEL_HEADER_BYTES),
  };
}

export function encodeWindowGrant(stream: number, bytes: number): Uint8Array {
  const payload = new Uint8Array(4);
  new DataView(payload.buffer).setUint32(0, bytes >>> 0, false);
  return encodeChannelFrame(ClientFrame.window, stream, payload);
}

export function encodeResizeFrame(stream: number, cols: number, rows: number): Uint8Array {
  const safeCols = Math.max(1, Math.min(500, Math.trunc(cols)));
  const safeRows = Math.max(1, Math.min(200, Math.trunc(rows)));
  const payload = new Uint8Array(4);
  const view = new DataView(payload.buffer);
  view.setUint16(0, safeCols, false);
  view.setUint16(2, safeRows, false);
  return encodeChannelFrame(ClientFrame.resize, stream, payload);
}

export function buildChannelWebSocketUrl(base: string, id: string, mintedUrl?: string): string {
  const baseUrl = new URL(base);
  const target =
    typeof mintedUrl === "string" && mintedUrl.trim().length > 0
      ? new URL(mintedUrl.trim(), baseUrl)
      : new URL(
          `${baseUrl.pathname.replace(/\/+$/, "")}/workspace/sandboxes/${encodeURIComponent(id)}/channel`,
          baseUrl.origin,
        );
  if (target.protocol === "https:") target.protocol = "wss:";
  else if (target.protocol === "http:") target.protocol = "ws:";
  else if (target.protocol !== "wss:" && target.protocol !== "ws:") {
    throw new Error(`Unsupported sandbox channel protocol: ${target.protocol}`);
  }
  return target.href;
}

function toBytes(data: unknown): Uint8Array | null {
  if (data instanceof Uint8Array) return data;
  if (data instanceof ArrayBuffer) return new Uint8Array(data);
  if (ArrayBuffer.isView(data)) {
    return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  }
  return null;
}

function defaultWebSocketFactory(url: string, protocols: readonly string[]): ChannelSocketLike {
  const WsCtor = globalThis.WebSocket as unknown as
    | (new (
        u: string,
        p: readonly string[],
      ) => ChannelSocketLike)
    | undefined;
  if (typeof WsCtor !== "function") {
    throw new Error("Node 22+ WebSocket support is required for `omega sandbox shell`.");
  }
  return new WsCtor(url, [...protocols]);
}

function parseJsonObject(bytes: Uint8Array): Record<string, unknown> {
  const parsed: unknown = JSON.parse(new TextDecoder().decode(bytes));
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    return {};
  }
  return parsed as Record<string, unknown>;
}

export async function runSandboxShell(options: SandboxShellOptions): Promise<SandboxShellResult> {
  const fetchFn = options.fetchImpl ?? globalThis.fetch;
  const wsFactory = options.webSocketFactory ?? defaultWebSocketFactory;
  const cleanBase = options.base.replace(/\/+$/, "");
  const tokenEndpoint = `${cleanBase}/workspace/sandboxes/${encodeURIComponent(options.id)}/channel/token`;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), options.timeoutMs ?? 30000);
  let tokenResponse: Response;
  try {
    tokenResponse = await fetchFn(tokenEndpoint, {
      method: "POST",
      headers: { ...options.headers, accept: "application/json" },
      signal: controller.signal,
    });
  } finally {
    clearTimeout(timer);
  }

  if (!tokenResponse.ok) {
    throw new Error(`Failed to mint sandbox channel token (HTTP ${tokenResponse.status}).`);
  }

  const tokenPayload = (await tokenResponse.json()) as Record<string, unknown>;
  const token = typeof tokenPayload.token === "string" ? tokenPayload.token.trim() : "";
  if (token.length === 0) {
    throw new Error("Sandbox channel token response did not include a valid token.");
  }
  const mintedUrl =
    typeof tokenPayload.url === "string"
      ? tokenPayload.url
      : typeof tokenPayload.wsUrl === "string"
        ? tokenPayload.wsUrl
        : undefined;

  const wsUrl = buildChannelWebSocketUrl(cleanBase, options.id, mintedUrl);
  const subprotocols = [SANDBOX_CHANNEL_SUBPROTOCOL, `${SANDBOX_CHANNEL_TOKEN_PREFIX}${token}`];
  const ws = wsFactory(wsUrl, subprotocols);
  ws.binaryType = "arraybuffer";

  const streamId = 1;
  const argv =
    typeof options.cmd === "string" && options.cmd.length > 0
      ? ["/bin/sh", "-lc", options.cmd]
      : ["/bin/sh"];
  const cols = options.cols ?? DEFAULT_PTY_COLS;
  const rows = options.rows ?? DEFAULT_PTY_ROWS;
  const term = options.term ?? DEFAULT_PTY_TERM;

  return new Promise<SandboxShellResult>((resolve, reject) => {
    let settled = false;
    const stdin = options.stdin;

    const detachStdin = (): void => {
      if (!stdin) return;
      stdin.off("data", onStdinData);
      stdin.off("end", onStdinEnd);
    };

    const finish = (result: SandboxShellResult): void => {
      if (settled) return;
      settled = true;
      detachStdin();
      try {
        ws.close(1000, "done");
      } catch {
        // ignore close errors on already-closing socket
      }
      resolve(result);
    };

    const fail = (error: Error): void => {
      if (settled) return;
      settled = true;
      detachStdin();
      try {
        ws.close(1011, "client_error");
      } catch {
        // ignore close errors
      }
      reject(error);
    };

    const onStdinData = (chunk: Buffer | string): void => {
      if (settled || ws.readyState !== 1) return;
      const bytes =
        typeof chunk === "string" ? new TextEncoder().encode(chunk) : new Uint8Array(chunk);
      if (bytes.byteLength > 0) {
        ws.send(encodeChannelFrame(ClientFrame.stdin, streamId, bytes));
      }
    };

    const onStdinEnd = (): void => {
      if (settled || ws.readyState !== 1) return;
      ws.send(encodeChannelFrame(ClientFrame.stdinEof, streamId));
    };

    ws.addEventListener("open", () => {
      const execReq: Record<string, unknown> = {
        argv,
        pty: { cols, rows, term },
      };
      if (typeof options.cwd === "string" && options.cwd.length > 0) {
        execReq.cwd = options.cwd;
      }
      ws.send(
        encodeChannelFrame(
          ClientFrame.exec,
          streamId,
          new TextEncoder().encode(JSON.stringify(execReq)),
        ),
      );
      if (stdin) {
        stdin.on("data", onStdinData);
        stdin.on("end", onStdinEnd);
      }
    });

    ws.addEventListener("message", (event: unknown) => {
      if (settled) return;
      const raw = (event as { data?: unknown })?.data;
      const bytes = toBytes(raw);
      if (!bytes) return;
      let frame: ChannelFrame;
      try {
        frame = decodeChannelFrame(bytes);
      } catch (err) {
        fail(err instanceof Error ? err : new Error(String(err)));
        return;
      }

      if (frame.type === ServerFrame.stdout) {
        if (!options.jsonOut && frame.payload.byteLength > 0) {
          options.writeStdout(frame.payload);
        }
        if (frame.payload.byteLength > 0 && ws.readyState === 1) {
          ws.send(encodeWindowGrant(frame.stream, frame.payload.byteLength));
        }
      } else if (frame.type === ServerFrame.stderr) {
        if (!options.jsonOut && frame.payload.byteLength > 0) {
          options.writeStderr(frame.payload);
        }
        if (frame.payload.byteLength > 0 && ws.readyState === 1) {
          ws.send(encodeWindowGrant(frame.stream, frame.payload.byteLength));
        }
      } else if (frame.type === ServerFrame.exit) {
        const info = parseJsonObject(frame.payload);
        const exitCode = typeof info.exitCode === "number" ? info.exitCode : 0;
        const signal = typeof info.signal === "string" ? info.signal : undefined;
        const durationMs = typeof info.durationMs === "number" ? info.durationMs : undefined;
        finish({
          exitCode,
          ...(signal !== undefined ? { signal } : {}),
          ...(durationMs !== undefined ? { durationMs } : {}),
        });
      } else if (frame.type === ServerFrame.error) {
        const info = parseJsonObject(frame.payload);
        const message =
          typeof info.message === "string" && info.message.length > 0
            ? info.message
            : typeof info.code === "string"
              ? info.code
              : "Sandbox channel error.";
        fail(new Error(message));
      }
    });

    ws.addEventListener("error", () => {
      fail(new Error("Sandbox shell WebSocket connection failed."));
    });

    ws.addEventListener("close", (event: unknown) => {
      if (settled) return;
      const code = (event as { code?: number })?.code ?? 1006;
      const reason = (event as { reason?: string })?.reason ?? "";
      fail(new Error(`Sandbox shell closed unexpectedly (${code}${reason ? `: ${reason}` : ""}).`));
    });
  });
}
