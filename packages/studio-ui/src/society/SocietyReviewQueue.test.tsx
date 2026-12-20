import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { SocietyReviewQueue, societyReviewQueueFromFold } from "./SocietyReviewQueue.js";
import type { StudioSocietyFold } from "@omega/studio-protocol/client";

const fold: StudioSocietyFold = {
  society: "s1",
  goal: "ship",
  rootNodeId: "root",
  roles: ["builder"],
  frames: 4,
  events: 0,
  lastSequence: -1,
  contiguous: true,
  ended: true,
  succeeded: true,
  reason: null,
  nodes: [
    {
      nodeId: "root",
      parentId: null,
      goal: "ship",
      depthRemaining: 0,
      status: "contracted",
      verified: false,
      members: null,
      firstFrame: 1,
      lastFrame: 4,
    },
  ],
  members: [
    {
      memberId: "failed",
      name: null,
      role: "builder",
      roles: [{ nodeId: "root", role: "builder" }],
      bids: [],
      holding: [],
      messages: [],
      tasks: { given: 1, completed: 0, failed: 1 },
      outputCharacters: 0,
    },
    {
      memberId: "unverified",
      name: null,
      role: "builder",
      roles: [{ nodeId: "root", role: "builder" }],
      bids: [],
      holding: [],
      messages: [],
      tasks: { given: 1, completed: 1, failed: 0 },
      outputCharacters: 0,
    },
  ],
};

describe("Studio society review queue", () => {
  it("orders failed before unverified and exposes the post-run rail", () => {
    const entries = societyReviewQueueFromFold(fold);
    expect(entries.map((entry) => entry.verdict)).toEqual(["failed", "unverified"]);
    expect(renderToStaticMarkup(<SocietyReviewQueue fold={fold} />)).toContain("Review queue");
  });

  it("does not render while the society is still running", () => {
    expect(renderToStaticMarkup(<SocietyReviewQueue fold={{ ...fold, ended: false }} />)).toBe("");
  });
});
