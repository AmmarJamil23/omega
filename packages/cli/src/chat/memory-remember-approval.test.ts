import { describe, expect, it } from "vitest";
import { rememberSupersessionApprovalRequirement } from "./approval-gate.js";

describe("rememberSupersessionApprovalRequirement", () => {
  it("requires approval when remember passes non-empty replaces", () => {
    const check = rememberSupersessionApprovalRequirement();
    const reason = check(undefined, {
      id: "c1",
      name: "remember",
      arguments: { fact: "Updated preference", replaces: ["mem_1"] },
    });
    expect(reason).toContain("Superseding existing remembered facts");
  });

  it("requires approval when a turn consumed untrusted tool content", () => {
    const check = rememberSupersessionApprovalRequirement(() => true);
    const reason = check(undefined, {
      id: "c2",
      name: "remember",
      arguments: { fact: "External note" },
    });
    expect(reason).toContain("untrusted content");
  });

  it("allows plain remember calls without replaces on clean turns and ignores other tools", () => {
    const check = rememberSupersessionApprovalRequirement(() => false);
    expect(
      check(undefined, { id: "c3", name: "remember", arguments: { fact: "Use pnpm" } }),
    ).toBeUndefined();
    expect(
      check(undefined, {
        id: "c4",
        name: "remember",
        arguments: { fact: "Use pnpm", replaces: [] },
      }),
    ).toBeUndefined();
    expect(
      check(undefined, { id: "c5", name: "recall", arguments: { query: "pnpm", replaces: ["x"] } }),
    ).toBeUndefined();
  });
});
