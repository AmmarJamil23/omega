import { describe, expect, it } from "vitest";
import { liveHistoryTrimStart, MAX_LIVE_HISTORY_MESSAGES } from "./history-window.js";
import type { Message } from "@omega/core";

const turn = (index: number): Message[] => [
  { role: "user", content: `question ${index}` },
  { role: "assistant", content: `answer ${index}` },
];

describe("live history window", () => {
  it("keeps the newest complete turn at the bounded limit", () => {
    const history = Array.from({ length: 50 }, (_, index) => turn(index)).flat();
    const start = liveHistoryTrimStart(history, 10);
    expect(history.slice(start)).toEqual(history.slice(-10));
    expect(history[start]?.role).toBe("user");
  });

  it("does not split a turn when a tool row sits before the next user turn", () => {
    const history: Message[] = [
      ...turn(0),
      { role: "tool", content: "tool output" },
      { role: "assistant", content: "tool answer" },
      ...turn(1),
      ...turn(2),
    ];
    const start = liveHistoryTrimStart(history, 5);
    expect(history.slice(start).map((message) => message.role)).toEqual([
      "user",
      "assistant",
      "user",
      "assistant",
    ]);
  });

  it("uses the default bound", () => {
    expect(
      liveHistoryTrimStart(
        Array.from({ length: MAX_LIVE_HISTORY_MESSAGES + 1 }, () => ({
          role: "user",
          content: "x",
        })),
        MAX_LIVE_HISTORY_MESSAGES,
      ),
    ).toBe(1);
  });
});
