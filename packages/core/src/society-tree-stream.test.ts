import { afterEach, describe, expect, it, vi } from "vitest";
import {
  SOCIETY_PROGRESS_COALESCE_WINDOW_MS,
  createSocietyProgressCoalescer,
} from "./society-tree.js";
import type { SocietyMemberEvent } from "./society-runtime.js";

const delta = (text: string): SocietyMemberEvent => ({
  kind: "member.delta",
  memberId: "member-1",
  subtaskId: "task-1",
  text,
});

describe("society tree progress stream", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("coalesces a 1,000-delta burst to one trailing event and keeps the last delta", () => {
    vi.useFakeTimers();
    const emitted: SocietyMemberEvent[] = [];
    const coalescer = createSocietyProgressCoalescer((event) => emitted.push(event));

    for (let index = 0; index < 1_000; index += 1) coalescer.push(delta(`delta-${index}`));
    expect(emitted).toEqual([]);

    vi.advanceTimersByTime(SOCIETY_PROGRESS_COALESCE_WINDOW_MS - 1);
    expect(emitted).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(emitted).toEqual([delta("delta-999")]);

    coalescer.push(delta("final"));
    coalescer.flush();
    expect(emitted).toEqual([delta("delta-999"), delta("final")]);
  });

  it("flushes a short stream before the member completes", () => {
    const emitted: SocietyMemberEvent[] = [];
    const coalescer = createSocietyProgressCoalescer((event) => emitted.push(event));

    coalescer.push(delta("last"));
    coalescer.push({
      kind: "member.completed",
      memberId: "member-1",
      subtaskId: "task-1",
      ok: true,
      summary: "done",
    });

    expect(emitted).toEqual([
      delta("last"),
      {
        kind: "member.completed",
        memberId: "member-1",
        subtaskId: "task-1",
        ok: true,
        summary: "done",
      },
    ]);
  });
});
