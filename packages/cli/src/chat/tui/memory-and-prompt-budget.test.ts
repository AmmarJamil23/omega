import { describe, expect, it } from "vitest";
import { InMemoryTraceSink } from "@omega/core";
import { CHAT_TRACE_SINK_MAX_EVENTS, perTurnTraceSink } from "../turn-trace-sink.js";
import { applyTuiEvent, initialTuiState, MAX_SETTLED_TOOL_CARD_CHARS, MAX_TUI_MESSAGES } from "./state.js";

describe("TUI long-session memory bounds", () => {
  it("caps retained TuiAppState.messages and settled tool card payloads across 250 turns with bounded RSS", () => {
    let state = initialTuiState({ model: "openai:gpt-4o-mini", busy: false } as Parameters<typeof initialTuiState>[0]);
    const rssBefore = process.memoryUsage().rss;
    const bigOutput = "x".repeat(MAX_SETTLED_TOOL_CARD_CHARS * 2);

    for (let turn = 1; turn <= 250; turn += 1) {
      state = applyTuiEvent(state, { type: "localEcho", text: `Turn ${turn}: what is ${turn} + 1?` });
      state = applyTuiEvent(state, { type: "tool", tool: { id: `t-${turn}`, name: "file_read", state: "ok", output: bigOutput } });
      state = applyTuiEvent(state, { type: "message", message: { id: `a-${turn}`, role: "assistant", text: `Answer ${turn}` } });
    }

    const rssAfter = process.memoryUsage().rss;
    const rssGrowthMb = (rssAfter - rssBefore) / (1024 * 1024);

    // Length stays strictly monotonic so Ink <Static> keeps printing turns past MAX_TUI_MESSAGES,
    // while settled messages older than the latest MAX_TUI_MESSAGES are compacted in-place.
    expect(state.messages.length).toBeGreaterThan(MAX_TUI_MESSAGES);
    expect(rssGrowthMb).toBeLessThan(50);
    const cutoff = state.messages.length - MAX_TUI_MESSAGES;
    for (let i = 0; i < cutoff; i += 1) {
      expect(state.messages[i]!.text).toBe("");
      expect(state.messages[i]!.tool).toBeUndefined();
    }
    expect(state.messages.at(-1)!.text).toBe("Answer 250");

    for (const msg of state.messages) {
      if (msg.tool?.output !== undefined) {
        expect(msg.tool.output.length).toBeLessThanOrEqual(MAX_SETTLED_TOOL_CARD_CHARS + 64);
      }
    }
  });

  it("preserves per-turn trace attribution after bounded-sink eviction past 500 events", () => {
    const sink = new InMemoryTraceSink({ maxEvents: CHAT_TRACE_SINK_MAX_EVENTS });
    for (let i = 0; i < 650; i += 1) {
      sink.record({ kind: "model.call", traceId: `trace-${i}`, timestamp: new Date().toISOString() } as never);
    }
    expect(sink.events.length).toBeLessThanOrEqual(CHAT_TRACE_SINK_MAX_EVENTS);
    const anchor = sink.events.at(-1);
    const startIndex = sink.events.length;
    sink.record({ kind: "model.call", traceId: "trace-final", timestamp: new Date().toISOString() } as never);
    const slice = perTurnTraceSink(sink, startIndex, { anchor, traceId: "trace-final" });
    expect(slice.events.length).toBeGreaterThanOrEqual(1);
  });
});
