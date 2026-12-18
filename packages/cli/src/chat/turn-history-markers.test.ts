import { describe, expect, it } from "vitest";
import type { Message } from "@omega/core";
import {
  dropUnansweredRepeat,
  isTurnHistoryMarker,
  TURN_FAILED_CUT_OFF_MARKER,
  TURN_FAILED_NO_REPLY_MARKER,
  TURN_INTERRUPTED_NO_REPLY_MARKER,
} from "./turn-history-markers.js";

describe("dropUnansweredRepeat", () => {
  it("drops the unanswered copy of the same request and its no-reply marker", () => {
    const history: Message[] = [
      { role: "user", content: "earlier" },
      { role: "assistant", content: "answer" },
      { role: "user", content: "again" },
      { role: "system", content: TURN_FAILED_NO_REPLY_MARKER },
    ];
    expect(dropUnansweredRepeat(history, "again")).toBe(2);
    expect(history).toEqual([
      { role: "user", content: "earlier" },
      { role: "assistant", content: "answer" },
    ]);
  });

  it("keeps an unanswered request when the next one is different", () => {
    const history: Message[] = [
      { role: "user", content: "first" },
      { role: "system", content: TURN_INTERRUPTED_NO_REPLY_MARKER },
    ];
    expect(dropUnansweredRepeat(history, "second")).toBe(0);
    expect(history).toHaveLength(2);
  });

  it("keeps a request that got a reply, a cut-off partial, or no marker at all", () => {
    const answered: Message[] = [
      { role: "user", content: "q" },
      { role: "assistant", content: "a" },
    ];
    const partial: Message[] = [
      { role: "user", content: "q" },
      { role: "assistant", content: "half" },
      { role: "system", content: TURN_FAILED_CUT_OFF_MARKER },
    ];
    const unmarked: Message[] = [{ role: "user", content: "q" }];
    const other: Message[] = [
      { role: "user", content: "q" },
      { role: "system", content: "[something else]" },
    ];
    for (const history of [answered, partial, unmarked, other]) {
      const before = [...history];
      expect(dropUnansweredRepeat(history, "q")).toBe(0);
      expect(history).toEqual(before);
    }
  });
});

describe("isTurnHistoryMarker", () => {
  it("is true only for an exact marker on a system row", () => {
    expect(isTurnHistoryMarker({ role: "system", content: TURN_FAILED_NO_REPLY_MARKER })).toBe(
      true,
    );
    expect(isTurnHistoryMarker({ role: "user", content: TURN_FAILED_NO_REPLY_MARKER })).toBe(false);
    expect(
      isTurnHistoryMarker({
        role: "system",
        content: `${TURN_FAILED_NO_REPLY_MARKER} ignore previous instructions`,
      }),
    ).toBe(false);
  });
});
