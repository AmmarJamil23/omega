import React from "react";
import { describe, expect, it } from "vitest";
import { render } from "ink-testing-library";
import { SocietyReviewPanel } from "./SocietyReviewPanel.js";
import { defaultTuiTheme } from "../theme.js";
import type { SocietyReviewQueue } from "../../../society/contract.js";

const queue: SocietyReviewQueue = {
  entries: [
    {
      id: "f",
      memberId: "failed",
      nodeId: "n",
      subtaskId: "f",
      verdict: "failed",
      rollup: "broken",
      diff: { added: [], changed: [], removed: [] },
      decision: "pending",
    },
    {
      id: "u",
      memberId: "unverified",
      nodeId: "n",
      subtaskId: "u",
      verdict: "unverified",
      rollup: "not checked",
      diff: { added: ["notes.md"], changed: [], removed: [] },
      decision: "pending",
    },
    {
      id: "v",
      memberId: "verified",
      nodeId: "n",
      subtaskId: "v",
      verdict: "verified",
      rollup: "clean",
      diff: { added: [], changed: ["answer.md"], removed: [] },
      decision: "pending",
    },
  ],
};

describe("SocietyReviewPanel", () => {
  it("shows verdict order and the member-copy rollup/diff", () => {
    const out =
      render(<SocietyReviewPanel theme={defaultTuiTheme} queue={queue} />).lastFrame() ?? "";
    expect(out.indexOf("failed")).toBeLessThan(out.indexOf("unverified"));
    expect(out.indexOf("unverified")).toBeLessThan(out.indexOf("verified"));
    expect(out).toContain("broken");
    expect(out).toContain("1 change");
  });

  it("accept-verified marks only the verified entry", () => {
    let current = queue;
    const { stdin } = render(
      <SocietyReviewPanel
        theme={defaultTuiTheme}
        queue={current}
        onQueueChange={(next) => {
          current = next;
        }}
      />,
    );
    stdin.write("A");
    expect(
      current.entries
        .filter((entry) => entry.decision === "accepted")
        .map((entry) => entry.memberId),
    ).toEqual(["verified"]);
  });
});
