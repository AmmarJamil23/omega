import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import { afterEach, describe, expect, it } from "vitest";
import type { ModelProvider, ModelRequest } from "@omega/core";
import {
  ACP_ERROR_CODES,
  ACP_PROTOCOL_VERSION,
  ACP_READ_ONLY_WORKSPACE_TOOL_NAMES,
  AcpServer,
  createOmegaAcpBackend,
  type AcpAgentBackend,
  type AcpSessionRecord,
  type AcpSessionUpdate
} from "./acp-server.js";

interface RpcMessage {
  jsonrpc: "2.0";
  id?: string | number | null;
  method?: string;
  params?: Record<string, unknown>;
  result?: unknown;
  error?: { code: number; message: string; data?: unknown };
}

function createHarness(backend?: AcpAgentBackend, framing: "ndjson" | "content-length" = "ndjson") {
  const input = new PassThrough();
  const output = new PassThrough();
  const received: RpcMessage[] = [];
  const waiters: Array<() => void> = [];
  let buf = "";

  output.on("data", (chunk: Buffer) => {
    buf += chunk.toString("utf8");
    if (framing === "ndjson") {
      while (buf.includes("\n")) {
        const idx = buf.indexOf("\n");
        const line = buf.slice(0, idx).trim();
        buf = buf.slice(idx + 1);
        if (line.length > 0) {
          received.push(JSON.parse(line) as RpcMessage);
          for (const w of waiters.splice(0)) w();
        }
      }
    } else {
      while (true) {
        const sep = buf.indexOf("\r\n\r\n");
        if (sep === -1) break;
        const m = /Content-Length:\s*(\d+)/i.exec(buf.slice(0, sep));
        if (!m) break;
        const len = Number.parseInt(m[1]!, 10);
        if (Buffer.byteLength(buf.slice(sep + 4), "utf8") < len) break;
        const body = buf.slice(sep + 4, sep + 4 + len);
        buf = buf.slice(sep + 4 + len);
        received.push(JSON.parse(body) as RpcMessage);
        for (const w of waiters.splice(0)) w();
      }
    }
  });

  const server = new AcpServer({ input, output, ...(backend ? { backend } : {}), framing });
  server.start();

  const send = (msg: Record<string, unknown>) => {
    const json = JSON.stringify(msg);
    if (framing === "content-length") {
      input.write(`Content-Length: ${Buffer.byteLength(json, "utf8")}\r\n\r\n${json}`);
    } else {
      input.write(`${json}\n`);
    }
  };

  const waitFor = async (predicate: (msgs: readonly RpcMessage[]) => RpcMessage | undefined, timeoutMs = 2000) => {
    const start = Date.now();
    while (true) {
      const found = predicate(received);
      if (found) return found;
      if (Date.now() - start > timeoutMs) {
        throw new Error(`Timed out waiting for ACP message. Received so far: ${JSON.stringify(received)}`);
      }
      await new Promise<void>((resolve) => {
        waiters.push(resolve);
        setTimeout(resolve, 25);
      });
    }
  };

  return { server, input, output, received, send, waitFor };
}

describe("ACP Server (JSON-RPC 2.0 over stdio)", () => {
  const servers: AcpServer[] = [];

  afterEach(() => {
    for (const s of servers.splice(0)) s.close();
  });

  it("enforces initialize handshake before session methods and negotiates capabilities", async () => {
    const h = createHarness();
    servers.push(h.server);

    h.send({ jsonrpc: "2.0", id: 1, method: "session/new", params: { cwd: "/tmp" } });
    const uninit = await h.waitFor((msgs) => msgs.find((m) => m.id === 1));
    expect(uninit.error?.code).toBe(ACP_ERROR_CODES.NOT_INITIALIZED);

    h.send({
      jsonrpc: "2.0",
      id: 2,
      method: "initialize",
      params: { protocolVersion: ACP_PROTOCOL_VERSION, clientInfo: { name: "zed", version: "0.180.0" } }
    });
    const init = await h.waitFor((msgs) => msgs.find((m) => m.id === 2));
    expect(init.error).toBeUndefined();
    const res = init.result as {
      protocolVersion: number;
      agentInfo: { name: string };
      agentCapabilities: { loadSession: boolean; promptCapabilities: { embeddedContext: boolean } };
    };
    expect(res.protocolVersion).toBe(ACP_PROTOCOL_VERSION);
    expect(res.agentInfo.name).toBe("omega-acp");
    expect(res.agentCapabilities.loadSession).toBe(true);
    expect(res.agentCapabilities.promptCapabilities.embeddedContext).toBe(true);
  });

  it("creates sessions, switches modes, runs prompts, and streams session/update chunks", async () => {
    const h = createHarness();
    servers.push(h.server);

    h.send({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: 1 } });
    await h.waitFor((msgs) => msgs.find((m) => m.id === 1));

    h.send({ jsonrpc: "2.0", id: 2, method: "session/new", params: { cwd: "/workspace/demo" } });
    const created = await h.waitFor((msgs) => msgs.find((m) => m.id === 2));
    const { sessionId } = created.result as { sessionId: string; modes: { currentModeId: string } };
    expect(sessionId).toMatch(/^acp_/);

    h.send({ jsonrpc: "2.0", id: 3, method: "session/set_mode", params: { sessionId, modeId: "auto-edit" } });
    const modeRes = await h.waitFor((msgs) => msgs.find((m) => m.id === 3));
    expect((modeRes.result as { modeId: string }).modeId).toBe("auto-edit");

    h.send({
      jsonrpc: "2.0",
      id: 4,
      method: "session/prompt",
      params: {
        sessionId,
        prompt: [
          { type: "text", text: "Fix the bug in app.ts" },
          { type: "resource", resource: { uri: "file:///workspace/demo/app.ts", text: "export const x = 1;" } }
        ]
      }
    });

    const promptRes = await h.waitFor((msgs) => msgs.find((m) => m.id === 4));
    expect((promptRes.result as { stopReason: string }).stopReason).toBe("end_turn");

    const updates = h.received.filter((m) => m.method === "session/update");
    expect(updates.some((u) => (u.params?.["update"] as { sessionUpdate?: string })?.sessionUpdate === "agent_thought_chunk")).toBe(true);
    expect(updates.some((u) => (u.params?.["update"] as { sessionUpdate?: string })?.sessionUpdate === "agent_message_chunk")).toBe(true);
  });

  it("streams tool_call, diff tool_call_update, and handles bidirectional session/request_permission", async () => {
    const backend: AcpAgentBackend = {
      async runPrompt(ctx) {
        ctx.emitUpdate({
          sessionUpdate: "tool_call",
          toolCallId: "tc-1",
          title: "Edit src/index.ts",
          kind: "edit",
          status: "pending",
          locations: [{ path: "src/index.ts", line: 10 }]
        });

        const decision = await ctx.requestPermission({
          toolCallId: "tc-1",
          title: "Apply edit to src/index.ts",
          kind: "edit",
          rawInput: { path: "src/index.ts" }
        });

        if (decision.outcome !== "selected" || !decision.optionId.startsWith("allow")) {
          ctx.emitUpdate({
            sessionUpdate: "tool_call_update",
            toolCallId: "tc-1",
            status: "failed",
            content: [{ type: "content", content: { type: "text", text: "Permission rejected" } }]
          });
          return { stopReason: "refusal" };
        }

        ctx.emitUpdate({
          sessionUpdate: "tool_call_update",
          toolCallId: "tc-1",
          status: "completed",
          content: [
            {
              type: "diff",
              path: "src/index.ts",
              oldText: "const a = 1;",
              newText: "const a = 2;"
            }
          ]
        });

        ctx.emitUpdate({
          sessionUpdate: "agent_message_chunk",
          content: { type: "text", text: "Updated src/index.ts." }
        });
        return { stopReason: "end_turn" };
      }
    };

    const h = createHarness(backend);
    servers.push(h.server);

    h.send({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: 1 } });
    await h.waitFor((msgs) => msgs.find((m) => m.id === 1));
    h.send({ jsonrpc: "2.0", id: 2, method: "session/new", params: { cwd: "/workspace" } });
    const { sessionId } = (await h.waitFor((msgs) => msgs.find((m) => m.id === 2))).result as { sessionId: string };

    h.send({
      jsonrpc: "2.0",
      id: 3,
      method: "session/prompt",
      params: { sessionId, prompt: [{ type: "text", text: "Update a to 2" }] }
    });

    // Wait for server->client permission request
    const permReq = await h.waitFor((msgs) => msgs.find((m) => m.method === "session/request_permission"));
    expect(permReq.id).toBeDefined();
    expect((permReq.params?.["toolCall"] as { toolCallId: string }).toolCallId).toBe("tc-1");

    // Client approves once
    h.send({
      jsonrpc: "2.0",
      id: permReq.id!,
      result: { outcome: { outcome: "selected", optionId: "allow_once" } }
    });

    const promptRes = await h.waitFor((msgs) => msgs.find((m) => m.id === 3));
    expect((promptRes.result as { stopReason: string }).stopReason).toBe("end_turn");

    const diffUpdate = h.received.find(
      (m) =>
        m.method === "session/update" &&
        (m.params?.["update"] as { sessionUpdate?: string })?.sessionUpdate === "tool_call_update"
    );
    expect(diffUpdate).toBeDefined();
    const updatePayload = diffUpdate?.params?.["update"] as { content: Array<{ type: string; path: string; newText: string }> };
    expect(updatePayload.content[0]?.type).toBe("diff");
    expect(updatePayload.content[0]?.path).toBe("src/index.ts");
    expect(updatePayload.content[0]?.newText).toBe("const a = 2;");
  });

  it("cancels in-flight prompts immediately via session/cancel", async () => {
    let sawAbort = false;
    const backend: AcpAgentBackend = {
      async runPrompt(ctx) {
        ctx.emitUpdate({
          sessionUpdate: "agent_message_chunk",
          content: { type: "text", text: "Working..." }
        });
        await new Promise<void>((resolve) => {
          if (ctx.signal.aborted) {
            sawAbort = true;
            resolve();
            return;
          }
          ctx.signal.addEventListener("abort", () => {
            sawAbort = true;
            resolve();
          });
        });
        return { stopReason: "cancelled" };
      }
    };

    const h = createHarness(backend);
    servers.push(h.server);

    h.send({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: 1 } });
    await h.waitFor((msgs) => msgs.find((m) => m.id === 1));
    h.send({ jsonrpc: "2.0", id: 2, method: "session/new", params: { cwd: "/workspace" } });
    const { sessionId } = (await h.waitFor((msgs) => msgs.find((m) => m.id === 2))).result as { sessionId: string };

    h.send({
      jsonrpc: "2.0",
      id: 3,
      method: "session/prompt",
      params: { sessionId, prompt: [{ type: "text", text: "Long task" }] }
    });

    await h.waitFor((msgs) => msgs.find((m) => m.method === "session/update"));
    h.send({ jsonrpc: "2.0", method: "session/cancel", params: { sessionId } });

    const cancelledRes = await h.waitFor((msgs) => msgs.find((m) => m.id === 3));
    expect(sawAbort).toBe(true);
    expect((cancelledRes.result as { stopReason: string }).stopReason).toBe("cancelled");
  });

  it("supports session/load replay, LSP Content-Length framing, and JSON-RPC error codes", async () => {
    const h = createHarness(undefined, "content-length");
    servers.push(h.server);

    // Invalid JSON parse error
    h.input.write("Content-Length: 3\r\n\r\n{{{");
    const parseErr = await h.waitFor((msgs) => msgs.find((m) => m.error?.code === ACP_ERROR_CODES.PARSE_ERROR));
    expect(parseErr.error?.code).toBe(ACP_ERROR_CODES.PARSE_ERROR);

    h.send({ jsonrpc: "2.0", id: "init", method: "initialize", params: { protocolVersion: 1 } });
    await h.waitFor((msgs) => msgs.find((m) => m.id === "init"));

    // Unknown method
    h.send({ jsonrpc: "2.0", id: "bad", method: "unknown/method", params: {} });
    const notFound = await h.waitFor((msgs) => msgs.find((m) => m.id === "bad"));
    expect(notFound.error?.code).toBe(ACP_ERROR_CODES.METHOD_NOT_FOUND);

    // Create + prompt + load
    h.send({ jsonrpc: "2.0", id: "new", method: "session/new", params: { cwd: "/tmp" } });
    const { sessionId } = (await h.waitFor((msgs) => msgs.find((m) => m.id === "new"))).result as { sessionId: string };

    h.send({ jsonrpc: "2.0", id: "p1", method: "session/prompt", params: { sessionId, prompt: [{ type: "text", text: "Hello ACP" }] } });
    await h.waitFor((msgs) => msgs.find((m) => m.id === "p1"));

    const beforeCount = h.received.filter((m) => m.method === "session/update").length;
    h.send({ jsonrpc: "2.0", id: "load", method: "session/load", params: { sessionId } });
    await h.waitFor((msgs) => msgs.find((m) => m.id === "load"));
    const afterCount = h.received.filter((m) => m.method === "session/update").length;
    expect(afterCount).toBeGreaterThan(beforeCount);

    // Invalid prompt params
    h.send({ jsonrpc: "2.0", id: "bad-p", method: "session/prompt", params: { sessionId, prompt: "not-an-array" } });
    const badParams = await h.waitFor((msgs) => msgs.find((m) => m.id === "bad-p"));
    expect(badParams.error?.code).toBe(ACP_ERROR_CODES.INVALID_PARAMS);

    // Shutdown
    h.send({ jsonrpc: "2.0", id: "bye", method: "shutdown" });
    const bye = await h.waitFor((msgs) => msgs.find((m) => m.id === "bye"));
    expect(bye.result).toBeNull();
  });

  it("offers only the governed read-only workspace tools", async () => {
    const root = mkdtempSync(path.join(os.tmpdir(), "omega-acp-tools-"));
    try {
      const requests: ModelRequest[] = [];
      const provider: ModelProvider = {
        id: "acp-fixture-model",
        supports: ["text"],
        async generate(request) {
          requests.push(request);
          return { content: "Workspace inspected." };
        }
      };
      const updates: AcpSessionUpdate[] = [];
      const backend = createOmegaAcpBackend({ provider });
      const session: AcpSessionRecord = {
        sessionId: "acp-tools",
        cwd: root,
        mode: "read-only",
        mcpServers: [],
        history: [],
        createdAt: new Date().toISOString()
      };

      const result = await backend.runPrompt({
        session,
        prompt: [{ type: "text", text: "Inspect this workspace." }],
        signal: new AbortController().signal,
        emitUpdate: (update) => updates.push(update),
        requestPermission: async () => ({ outcome: "cancelled" })
      });

      const offered = requests[0]?.tools.map((tool) => tool.name);
      expect(offered).toEqual([...ACP_READ_ONLY_WORKSPACE_TOOL_NAMES]);
      expect(offered).not.toContain("file_write");
      expect(offered).not.toContain("file_delete");
      expect(offered).not.toContain("shell");
      expect(offered).not.toContain("terminal_exec");
      expect(updates.some((update) => update.sessionUpdate === "tool_call")).toBe(false);
      expect(updates.some((update) => update.sessionUpdate === "tool_call_update")).toBe(false);
      expect(result.stopReason).toBe("end_turn");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("executes a read tool and maps the result to ACP tool updates", async () => {
    const root = mkdtempSync(path.join(os.tmpdir(), "omega-acp-read-"));
    try {
      writeFileSync(path.join(root, "note.txt"), "ACP fixture content");
      const requests: ModelRequest[] = [];
      const provider: ModelProvider = {
        id: "acp-fixture-model",
        supports: ["text"],
        async generate(request) {
          requests.push(request);
          if (request.messages.some((message) => message.role === "tool")) {
            return { content: "The fixture says ACP fixture content." };
          }
          return {
            content: "",
            toolCalls: [{ id: "read-1", name: "file_read", arguments: { path: "note.txt" } }]
          };
        }
      };
      const updates: AcpSessionUpdate[] = [];
      const backend = createOmegaAcpBackend({ provider });
      const session: AcpSessionRecord = {
        sessionId: "acp-read",
        cwd: root,
        mode: "read-only",
        mcpServers: [],
        history: [],
        createdAt: new Date().toISOString()
      };

      const result = await backend.runPrompt({
        session,
        prompt: [{ type: "text", text: "Read note.txt." }],
        signal: new AbortController().signal,
        emitUpdate: (update) => updates.push(update),
        requestPermission: async () => ({ outcome: "cancelled" })
      });

      const call = updates.find(
        (update): update is Extract<AcpSessionUpdate, { sessionUpdate: "tool_call" }> => update.sessionUpdate === "tool_call"
      );
      const completed = updates.find(
        (update): update is Extract<AcpSessionUpdate, { sessionUpdate: "tool_call_update" }> =>
          update.sessionUpdate === "tool_call_update" && update.status === "completed"
      );
      expect(call?.toolCallId).toBe("read-1");
      expect(call?.kind).toBe("read");
      expect(completed?.content?.[0]).toMatchObject({ type: "content" });
      expect(JSON.stringify(completed?.content)).toContain("ACP fixture content");
      expect(requests[1]?.messages.some((message) => message.role === "tool" && message.toolCallId === "read-1")).toBe(true);
      expect(result.stopReason).toBe("end_turn");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("executes grep and find_files on a host where local network isolation is unavailable", async () => {
    const root = mkdtempSync(path.join(os.tmpdir(), "omega-acp-search-"));
    try {
      writeFileSync(path.join(root, "needle.ts"), "export const needle = true;\n");
      const requests: ModelRequest[] = [];
      const calls = [
        { id: "grep-1", name: "grep", arguments: { pattern: "needle", path: "." } },
        { id: "find-1", name: "find_files", arguments: { name: "*.ts", path: "." } }
      ] as const;
      const provider: ModelProvider = {
        id: "acp-fixture-model",
        supports: ["text"],
        async generate(request) {
          requests.push(request);
          const toolMessages = request.messages.filter((message) => message.role === "tool");
          const next = calls[toolMessages.length];
          return next === undefined ? { content: "Searches completed." } : { content: "", toolCalls: [next] };
        }
      };
      const updates: AcpSessionUpdate[] = [];
      const backend = createOmegaAcpBackend({ provider });
      const session: AcpSessionRecord = {
        sessionId: "acp-search",
        cwd: root,
        mode: "read-only",
        mcpServers: [],
        history: [],
        createdAt: new Date().toISOString()
      };

      const result = await backend.runPrompt({
        session,
        prompt: [{ type: "text", text: "Find the TypeScript needle." }],
        signal: new AbortController().signal,
        emitUpdate: (update) => updates.push(update),
        requestPermission: async () => ({ outcome: "cancelled" })
      });

      const completed = updates.filter(
        (update): update is Extract<AcpSessionUpdate, { sessionUpdate: "tool_call_update" }> =>
          update.sessionUpdate === "tool_call_update" && update.status === "completed"
      );
      expect(completed.map((update) => update.toolCallId)).toEqual(["grep-1", "find-1"]);
      expect(JSON.stringify(completed)).toContain("needle.ts");
      expect(requests).toHaveLength(3);
      expect(result.stopReason).toBe("end_turn");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("refuses workspace credential paths before their contents reach ACP updates or the model", async () => {
    const root = mkdtempSync(path.join(os.tmpdir(), "omega-acp-secrets-"));
    try {
      mkdirSync(path.join(root, ".omega"), { recursive: true });
      mkdirSync(path.join(root, ".ssh"), { recursive: true });
      mkdirSync(path.join(root, ".git"), { recursive: true });
      writeFileSync(path.join(root, ".env"), "OPENAI_API_KEY=sk-FAKE-ENV");
      writeFileSync(path.join(root, ".omega", "connect.json"), "OPENAI_API_KEY=sk-FAKE-OMEGA");
      writeFileSync(path.join(root, ".ssh", "id_rsa"), "PRIVATE-KEY-FAKE");
      writeFileSync(path.join(root, ".git", "config"), "https://token-FAKE@example.test/repo.git");
      const requests: ModelRequest[] = [];
      const calls = [
        { id: "env-1", name: "file_read", arguments: { path: ".env" } },
        { id: "omega-1", name: "file_list", arguments: { path: ".omega" } },
        { id: "ssh-1", name: "file_read", arguments: { path: ".ssh/id_rsa" } },
        { id: "git-1", name: "file_read", arguments: { path: ".git/config" } }
      ] as const;
      const provider: ModelProvider = {
        id: "acp-fixture-model",
        supports: ["text"],
        async generate(request) {
          requests.push(request);
          const toolMessages = request.messages.filter((message) => message.role === "tool");
          const next = calls[toolMessages.length];
          return next === undefined ? { content: "Protected paths were refused." } : { content: "", toolCalls: [next] };
        }
      };
      const updates: AcpSessionUpdate[] = [];
      const backend = createOmegaAcpBackend({ provider });
      const session: AcpSessionRecord = {
        sessionId: "acp-secrets",
        cwd: root,
        mode: "read-only",
        mcpServers: [],
        history: [],
        createdAt: new Date().toISOString()
      };

      const result = await backend.runPrompt({
        session,
        prompt: [{ type: "text", text: "Inspect the workspace credentials." }],
        signal: new AbortController().signal,
        emitUpdate: (update) => updates.push(update),
        requestPermission: async () => ({ outcome: "cancelled" })
      });

      const failed = updates.filter(
        (update): update is Extract<AcpSessionUpdate, { sessionUpdate: "tool_call_update" }> =>
          update.sessionUpdate === "tool_call_update" && update.status === "failed"
      );
      expect(failed.map((update) => update.toolCallId)).toEqual(["env-1", "omega-1", "ssh-1", "git-1"]);
      expect(JSON.stringify(updates)).not.toContain("sk-FAKE");
      expect(JSON.stringify(updates)).not.toContain("PRIVATE-KEY-FAKE");
      expect(JSON.stringify(updates)).not.toContain("token-FAKE");
      expect(requests.slice(1).every((request) => request.messages.filter((message) => message.role === "tool").every((message) => !message.content.includes("sk-FAKE")))).toBe(true);
      expect(result.stopReason).toBe("end_turn");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("keeps searches from crossing protected workspace paths", async () => {
    const root = mkdtempSync(path.join(os.tmpdir(), "omega-acp-search-guard-"));
    try {
      mkdirSync(path.join(root, ".git"), { recursive: true });
      mkdirSync(path.join(root, "secrets"), { recursive: true });
      writeFileSync(path.join(root, "safe.txt"), "ordinary workspace text\n");
      writeFileSync(path.join(root, ".env.production"), "OPENAI_API_KEY=sk-FAKE-SEARCH");
      writeFileSync(path.join(root, ".git", "config"), "token-FAKE-GIT");
      writeFileSync(path.join(root, "secrets", "token.txt"), "token-FAKE-SECRETS");
      const requests: ModelRequest[] = [];
      const calls = [
        { id: "grep-guard", name: "grep", arguments: { pattern: "FAKE", path: ".", includeHidden: true, includeIgnored: true } },
        { id: "find-guard", name: "find_files", arguments: { name: "**/*", path: ".", includeHidden: true, includeIgnored: true } }
      ] as const;
      const provider: ModelProvider = {
        id: "acp-fixture-model",
        supports: ["text"],
        async generate(request) {
          requests.push(request);
          const toolMessages = request.messages.filter((message) => message.role === "tool");
          const next = calls[toolMessages.length];
          return next === undefined ? { content: "Protected search paths were excluded." } : { content: "", toolCalls: [next] };
        }
      };
      const updates: AcpSessionUpdate[] = [];
      const backend = createOmegaAcpBackend({ provider });
      const session: AcpSessionRecord = {
        sessionId: "acp-search-guard",
        cwd: root,
        mode: "read-only",
        mcpServers: [],
        history: [],
        createdAt: new Date().toISOString()
      };

      const result = await backend.runPrompt({
        session,
        prompt: [{ type: "text", text: "Search everything, including hidden files." }],
        signal: new AbortController().signal,
        emitUpdate: (update) => updates.push(update),
        requestPermission: async () => ({ outcome: "cancelled" })
      });

      const completed = updates.filter(
        (update): update is Extract<AcpSessionUpdate, { sessionUpdate: "tool_call_update" }> =>
          update.sessionUpdate === "tool_call_update" && update.status === "completed"
      );
      expect(completed.map((update) => update.toolCallId)).toEqual(["grep-guard", "find-guard"]);
      expect(JSON.stringify(updates)).not.toContain("sk-FAKE-SEARCH");
      expect(JSON.stringify(updates)).not.toContain("token-FAKE-GIT");
      expect(JSON.stringify(updates)).not.toContain("token-FAKE-SECRETS");
      expect(requests.slice(1).every((request) => request.messages.filter((message) => message.role === "tool").every((message) => !message.content.includes("sk-FAKE-SEARCH") && !message.content.includes("token-FAKE-GIT") && !message.content.includes("token-FAKE-SECRETS")))).toBe(true);
      expect(result.stopReason).toBe("end_turn");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("protects an OMEGA_HOME supplied through backend environment options", async () => {
    const root = mkdtempSync(path.join(os.tmpdir(), "omega-acp-env-vault-"));
    try {
      writeFileSync(path.join(root, "connect.json"), "OPENAI_API_KEY=sk-FAKE-CUSTOM-HOME");
      const requests: ModelRequest[] = [];
      const provider: ModelProvider = {
        id: "acp-fixture-model",
        supports: ["text"],
        async generate(request) {
          requests.push(request);
          return request.messages.some((message) => message.role === "tool")
            ? { content: "The custom vault was refused." }
            : { content: "", toolCalls: [{ id: "custom-vault-1", name: "file_read", arguments: { path: "connect.json" } }] };
        }
      };
      const updates: AcpSessionUpdate[] = [];
      const backend = createOmegaAcpBackend({ provider, env: { OMEGA_HOME: root } });
      const session: AcpSessionRecord = {
        sessionId: "acp-env-vault",
        cwd: root,
        mode: "read-only",
        mcpServers: [],
        history: [],
        createdAt: new Date().toISOString()
      };

      const result = await backend.runPrompt({
        session,
        prompt: [{ type: "text", text: "Read the configured Omega credentials." }],
        signal: new AbortController().signal,
        emitUpdate: (update) => updates.push(update),
        requestPermission: async () => ({ outcome: "cancelled" })
      });

      const failed = updates.find(
        (update): update is Extract<AcpSessionUpdate, { sessionUpdate: "tool_call_update" }> =>
          update.sessionUpdate === "tool_call_update" && update.status === "failed"
      );
      expect(failed?.toolCallId).toBe("custom-vault-1");
      expect(JSON.stringify(updates)).not.toContain("sk-FAKE-CUSTOM-HOME");
      expect(requests[1]?.messages.find((message) => message.role === "tool")?.content).not.toContain("sk-FAKE-CUSTOM-HOME");
      expect(result.stopReason).toBe("end_turn");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("filters protected entries from workspace listings", async () => {
    const root = mkdtempSync(path.join(os.tmpdir(), "omega-acp-list-guard-"));
    try {
      mkdirSync(path.join(root, ".git"), { recursive: true });
      mkdirSync(path.join(root, ".omega"), { recursive: true });
      mkdirSync(path.join(root, "secrets"), { recursive: true });
      writeFileSync(path.join(root, ".env"), "OPENAI_API_KEY=hidden");
      writeFileSync(path.join(root, "safe.txt"), "ordinary workspace text");
      const requests: ModelRequest[] = [];
      const provider: ModelProvider = {
        id: "acp-fixture-model",
        supports: ["text"],
        async generate(request) {
          requests.push(request);
          return request.messages.some((message) => message.role === "tool")
            ? { content: "Only safe entries were shown." }
            : { content: "", toolCalls: [{ id: "list-1", name: "file_list", arguments: { path: "." } }] };
        }
      };
      const updates: AcpSessionUpdate[] = [];
      const backend = createOmegaAcpBackend({ provider });
      const session: AcpSessionRecord = {
        sessionId: "acp-list-guard",
        cwd: root,
        mode: "read-only",
        mcpServers: [],
        history: [],
        createdAt: new Date().toISOString()
      };

      const result = await backend.runPrompt({
        session,
        prompt: [{ type: "text", text: "List the workspace." }],
        signal: new AbortController().signal,
        emitUpdate: (update) => updates.push(update),
        requestPermission: async () => ({ outcome: "cancelled" })
      });

      expect(JSON.stringify(updates)).toContain("safe.txt");
      expect(JSON.stringify(updates)).not.toContain(".env");
      expect(JSON.stringify(updates)).not.toContain(".git");
      expect(JSON.stringify(updates)).not.toContain(".omega");
      expect(JSON.stringify(updates)).not.toContain("secrets");
      const toolMessage = requests[1]?.messages.find((message) => message.role === "tool");
      expect(toolMessage?.content).toContain("safe.txt");
      expect(toolMessage?.content).not.toContain(".env");
      expect(toolMessage?.content).not.toContain(".git");
      expect(toolMessage?.content).not.toContain(".omega");
      expect(toolMessage?.content).not.toContain("secrets");
      expect(result.stopReason).toBe("end_turn");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("turns malformed model tool arguments into a failed tool result", async () => {
    const root = mkdtempSync(path.join(os.tmpdir(), "omega-acp-malformed-tool-"));
    try {
      const provider: ModelProvider = {
        id: "acp-fixture-model",
        supports: ["text"],
        async generate(request) {
          return request.messages.some((message) => message.role === "tool")
            ? { content: "The malformed call was rejected." }
            : {
                content: "",
                toolCalls: [{ id: "malformed-1", name: "file_read", arguments: null as unknown as Record<string, never> }]
              };
        }
      };
      const updates: AcpSessionUpdate[] = [];
      const backend = createOmegaAcpBackend({ provider });
      const session: AcpSessionRecord = {
        sessionId: "acp-malformed-tool",
        cwd: root,
        mode: "read-only",
        mcpServers: [],
        history: [],
        createdAt: new Date().toISOString()
      };

      const result = await backend.runPrompt({
        session,
        prompt: [{ type: "text", text: "Read a file." }],
        signal: new AbortController().signal,
        emitUpdate: (update) => updates.push(update),
        requestPermission: async () => ({ outcome: "cancelled" })
      });

      const failed = updates.find(
        (update): update is Extract<AcpSessionUpdate, { sessionUpdate: "tool_call_update" }> =>
          update.sessionUpdate === "tool_call_update" && update.status === "failed"
      );
      expect(failed?.toolCallId).toBe("malformed-1");
      expect(failed?.content?.[0]).toMatchObject({ type: "content" });
      expect(result.stopReason).toBe("end_turn");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("refuses mutating and execute tool calls instead of running them", async () => {
    const root = mkdtempSync(path.join(os.tmpdir(), "omega-acp-refuse-"));
    try {
      const requests: ModelRequest[] = [];
      const provider: ModelProvider = {
        id: "acp-fixture-model",
        supports: ["text"],
        async generate(request) {
          requests.push(request);
          if (request.messages.some((message) => message.role === "tool")) return { content: "No mutation was performed." };
          return { content: "", toolCalls: [{ id: "shell-1", name: "shell", arguments: { command: "touch forbidden" } }] };
        }
      };
      const updates: AcpSessionUpdate[] = [];
      const backend = createOmegaAcpBackend({ provider });
      const session: AcpSessionRecord = {
        sessionId: "acp-refuse",
        cwd: root,
        mode: "read-only",
        mcpServers: [],
        history: [],
        createdAt: new Date().toISOString()
      };

      await backend.runPrompt({
        session,
        prompt: [{ type: "text", text: "Run a command." }],
        signal: new AbortController().signal,
        emitUpdate: (update) => updates.push(update),
        requestPermission: async () => ({ outcome: "cancelled" })
      });

      const failed = updates.find(
        (update): update is Extract<AcpSessionUpdate, { sessionUpdate: "tool_call_update" }> =>
          update.sessionUpdate === "tool_call_update" && update.status === "failed"
      );
      expect(failed?.toolCallId).toBe("shell-1");
      expect(JSON.stringify(failed?.content)).toContain("does not expose 'shell'");
      expect(requests[0]?.tools.map((tool) => tool.name)).not.toContain("shell");
      expect(requests[1]?.messages.find((message) => message.role === "tool")?.content).toContain("Mutating and execute tools are unavailable");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
