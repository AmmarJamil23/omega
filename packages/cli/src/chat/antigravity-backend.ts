import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { createInterface } from "node:readline";
import type {
  ContentPart,
  Message,
  ModelProvider,
  ModelRequest,
  ModelResponse,
  ModelStreamEvent,
  ModelUsage,
} from "@omega/core";
import {
  findAntigravityBinary,
  ANTIGRAVITY_BACKEND,
  ANTIGRAVITY_DEFAULT_MODEL,
} from "../auth-antigravity-routes.js";

const DEFAULT_TIMEOUT_MS = 300_000;
const MAX_LINE_CHARS = 16 * 1024 * 1024;

export interface AntigravityModelProviderOptions {
  readonly id?: string;
  readonly model?: string;
  readonly env?: NodeJS.ProcessEnv;
  readonly cwd?: string;
  readonly timeoutMs?: number;
}

function contentText(content: string | readonly ContentPart[] | undefined): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map((part) => {
      if (part.type === "text") return part.text;
      if (part.type === "image") return "[image]";
      if (part.type === "file") return "[file]";
      return "";
    })
    .join("");
}

function promptFromMessages(messages: readonly Message[]): string {
  return messages
    .map((message) => {
      const label =
        message.role === "system"
          ? "System"
          : message.role === "assistant"
            ? "Assistant"
            : message.role === "tool"
              ? "Tool"
              : "User";
      return `${label}:\n${contentText(message.content)}\n`;
    })
    .join("\n");
}

function resultText(event: Record<string, unknown>): string | undefined {
  const result = event["result"];
  if (typeof result === "string") return result;
  if (result !== null && typeof result === "object") {
    const record = result as Record<string, unknown>;
    for (const key of ["response", "text", "content", "message"]) {
      if (typeof record[key] === "string") return record[key] as string;
    }
  }
  for (const key of ["response", "text", "content"]) {
    if (typeof event[key] === "string") return event[key] as string;
  }
  return undefined;
}

function resultUsage(event: Record<string, unknown>): ModelUsage | undefined {
  const raw =
    event["usage"] ??
    (event["result"] !== null && typeof event["result"] === "object"
      ? (event["result"] as Record<string, unknown>)["usage"]
      : undefined);
  if (raw === null || typeof raw !== "object") return undefined;
  const usage = raw as Record<string, unknown>;
  const inputTokens = Number(usage["input_tokens"] ?? usage["inputTokens"] ?? 0);
  const outputTokens = Number(usage["output_tokens"] ?? usage["outputTokens"] ?? 0);
  const totalTokens = Number(
    usage["total_tokens"] ?? usage["totalTokens"] ?? inputTokens + outputTokens,
  );
  if (
    ![inputTokens, outputTokens, totalTokens].every((value) => Number.isFinite(value) && value >= 0)
  )
    return undefined;
  return { inputTokens, outputTokens, totalTokens };
}

function errorText(event: Record<string, unknown>): string | undefined {
  const error = event["error"];
  if (typeof error === "string") return error;
  if (error !== null && typeof error === "object") {
    const message = (error as Record<string, unknown>)["message"];
    if (typeof message === "string") return message;
  }
  return undefined;
}

function terminate(child: ChildProcessWithoutNullStreams): void {
  if (child.exitCode === null && child.signalCode === null) child.kill();
}

/** ModelProvider backed by the official agy CLI. OAuth state remains entirely inside agy. */
export class AntigravityModelProvider implements ModelProvider {
  readonly id: string;
  readonly supports = ["text", "image"] as const;
  readonly honorsMaxOutputTokens = false;
  readonly billing = "paid" as const;
  readonly billingSource = "caller" as const;
  readonly requestModel: string;
  private readonly env: NodeJS.ProcessEnv;
  private readonly cwd: string;
  private readonly timeoutMs: number;

  constructor(options: AntigravityModelProviderOptions = {}) {
    this.id = options.id ?? options.model ?? ANTIGRAVITY_DEFAULT_MODEL;
    this.requestModel = options.model ?? ANTIGRAVITY_DEFAULT_MODEL;
    this.env = options.env ?? process.env;
    this.cwd = options.cwd ?? process.cwd();
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  }

  async generate(request: ModelRequest): Promise<ModelResponse> {
    let content = "";
    let usage: ModelUsage | undefined;
    for await (const event of this.stream(request)) {
      if (event.kind === "model.stream.delta" && typeof event.content === "string")
        content += event.content;
      if (event.kind === "model.stream.completed") usage = event.response?.usage;
    }
    return { content, ...(usage !== undefined ? { usage } : {}) };
  }

  async *stream(request: ModelRequest): AsyncIterable<ModelStreamEvent> {
    const found = findAntigravityBinary(this.env);
    if (!found.ok) {
      throw new Error(found.reason);
    }
    if (request.tools.length > 0) {
      // agy's native tools execute in its own process. Omega does not delegate host-side tool
      // execution to that process, so keep this route text-only until an ACP tool bridge is present.
      throw new Error(
        "Google Antigravity currently supports text turns in Omega; remove tools and retry.",
      );
    }
    const child = spawn(
      found.path,
      [
        "--input-format",
        "stream-json",
        "--output-format",
        "stream-json",
        "--disable-slash-commands",
        "--model",
        this.requestModel,
      ],
      {
        cwd: this.cwd,
        env: this.env,
        stdio: ["pipe", "pipe", "pipe"],
        windowsHide: true,
      },
    );
    let timer: ReturnType<typeof setTimeout> | undefined;
    let aborted = false;
    const abort = (): void => {
      aborted = true;
      terminate(child);
    };
    request.signal?.addEventListener("abort", abort, { once: true });
    timer = setTimeout(() => terminate(child), this.timeoutMs);
    timer.unref?.();
    child.stderr.resume();
    try {
      child.stdin.write(
        `${JSON.stringify({ event: "user", message: { content: promptFromMessages(request.messages) } })}\n`,
      );
      child.stdin.end();
      yield { kind: "model.stream.started" };
      const lines = createInterface({ input: child.stdout, crlfDelay: Infinity });
      let answer = "";
      let usage: ModelUsage | undefined;
      let status = "";
      for await (const rawLine of lines) {
        if (rawLine.length > MAX_LINE_CHARS) continue;
        const line = rawLine.trim();
        if (!line.startsWith("{")) continue;
        let event: Record<string, unknown>;
        try {
          const parsed: unknown = JSON.parse(line);
          if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) continue;
          event = parsed as Record<string, unknown>;
        } catch {
          continue;
        }
        const eventType = typeof event["event"] === "string" ? event["event"] : "";
        if (eventType === "step_update") {
          const step = event["step_update"];
          const stepRecord =
            step !== null && typeof step === "object" ? (step as Record<string, unknown>) : event;
          const delta = stepRecord["text_delta"];
          if (typeof delta === "string" && delta.length > 0) {
            answer += delta;
            yield { kind: "model.stream.delta", content: delta };
          }
          const stepUsage = resultUsage(stepRecord);
          if (stepUsage !== undefined) usage = stepUsage;
        } else if (eventType === "result") {
          status = typeof event["status"] === "string" ? (event["status"] as string) : "";
          const finalText = resultText(event);
          if (answer.length === 0 && finalText !== undefined && finalText.length > 0) {
            answer = finalText;
            yield { kind: "model.stream.delta", content: finalText };
          }
          usage = resultUsage(event) ?? usage;
        } else if (eventType === "error" || errorText(event) !== undefined) {
          throw new Error(errorText(event) ?? "agy returned an error");
        }
      }
      if (aborted || request.signal?.aborted === true)
        throw request.signal?.reason ?? new Error("Antigravity request cancelled.");
      if (child.exitCode !== null && child.exitCode !== 0)
        throw new Error(`agy exited with code ${child.exitCode}${status ? ` (${status})` : ""}.`);
      if (answer.length === 0) throw new Error("agy returned an empty response.");
      yield {
        kind: "model.stream.completed",
        response: { content: answer, ...(usage !== undefined ? { usage } : {}) },
      };
    } catch (error) {
      if (aborted || request.signal?.aborted === true) {
        throw new Error("Google Antigravity request cancelled.");
      }
      throw error;
    } finally {
      if (timer !== undefined) clearTimeout(timer);
      request.signal?.removeEventListener("abort", abort);
      terminate(child);
    }
  }
}

export function createAntigravityModelProvider(
  options: AntigravityModelProviderOptions = {},
): AntigravityModelProvider {
  return new AntigravityModelProvider(options);
}

export { ANTIGRAVITY_BACKEND, ANTIGRAVITY_DEFAULT_MODEL };
