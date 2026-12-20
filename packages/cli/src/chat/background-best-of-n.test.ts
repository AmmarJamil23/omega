import { describe, expect, it } from "vitest";
import { diffSizeFromStat, rankBackgroundBestOfCandidates } from "./background-best-of-n.js";
import { parseBackgroundCommand } from "./background-tasks.js";

const agents = [
  { id: "researcher", name: "Researcher", scope: "read-only" as const, instructions: "" },
  { id: "coder", name: "Coder", scope: "all" as const, instructions: "" },
];

describe("background best-of-N", () => {
  it("admits at most three coder attempts and strips the control flag from the task", () => {
    expect(parseBackgroundCommand("coder --tries 3 fix the parser", agents)).toMatchObject({
      ok: true,
      agent: agents[1],
      task: "fix the parser",
      tries: 3,
    });
    expect(parseBackgroundCommand("researcher --tries 2 inspect the parser", agents)).toEqual({
      ok: false,
      reason: "tries_requires_coder",
    });
    expect(parseBackgroundCommand("coder --tries 4 fix the parser", agents)).toEqual({
      ok: false,
      reason: "tries_must_be_between_1_and_3",
    });
  });

  it("ranks passing attempts before the smallest diff", () => {
    expect(diffSizeFromStat(" 3 files changed, 4 insertions(+), 2 deletions(-)\n")).toBe(6);
    const ranked = rankBackgroundBestOfCandidates([
      {
        id: "bg-2",
        attempt: 1,
        status: "done",
        verification: { command: "pnpm test", passed: true, exitCode: 0, durationMs: 1 },
        diffStat: "2 files changed, 20 insertions(+), 5 deletions(-)",
      },
      {
        id: "bg-3",
        attempt: 2,
        status: "done",
        verification: { command: "pnpm test", passed: false, exitCode: 1, durationMs: 1 },
        diffStat: "1 file changed, 1 insertion(+), 0 deletions(-)",
      },
      {
        id: "bg-4",
        attempt: 3,
        status: "done",
        verification: { command: "pnpm test", passed: true, exitCode: 0, durationMs: 1 },
        diffStat: "1 file changed, 2 insertions(+), 1 deletion(-)",
      },
    ]);
    expect(ranked.map((candidate) => candidate.id)).toEqual(["bg-4", "bg-2", "bg-3"]);
  });
});
