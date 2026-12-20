import { describe, expect, it } from "vitest";
import {
  DEFAULT_SOCIETY_LARGE_SWARM_THRESHOLD,
  renderSocietyLaunchCard,
  societyLaunchNeedsExplicitConfirmation,
  societyLaunchSpendCapFromBudgets,
  validateSocietyLaunch,
} from "./society-launch-card.js";

const base = {
  goal: "Ship the release",
  teams: [{ name: "review", members: 4 }],
  members: 4,
  concurrency: 2,
  placement: "local",
  wallClockSeconds: 120,
  approvalPolicy: "ask before writes",
} as const;

describe("society launch card", () => {
  it("requires a spend cap before launch", () => {
    const result = validateSocietyLaunch(base);
    expect(result.ok).toBe(false);
    expect(result.reason).toContain("spend cap is required");
    expect(renderSocietyLaunchCard(base)).toContain("REQUIRED");
  });

  it("uses the run budget as the default, then the chat hard budget", () => {
    expect(
      societyLaunchSpendCapFromBudgets({ runBudget: { costUsd: 0.25 }, hardBudgetUsd: 1 }),
    ).toEqual({ kind: "usd", amount: 0.25 });
    expect(
      societyLaunchSpendCapFromBudgets({ runBudget: { tokens: 10_000 }, hardBudgetUsd: 1 }),
    ).toEqual({ kind: "tokens", amount: 10_000 });
    expect(societyLaunchSpendCapFromBudgets({ hardBudgetUsd: 1 })).toEqual({
      kind: "usd",
      amount: 1,
    });
    expect(societyLaunchSpendCapFromBudgets({})).toBeUndefined();
  });

  it("requires explicit confirmation only above 32 members", () => {
    expect(DEFAULT_SOCIETY_LARGE_SWARM_THRESHOLD).toBe(32);
    expect(societyLaunchNeedsExplicitConfirmation(32)).toBe(false);
    expect(societyLaunchNeedsExplicitConfirmation(33)).toBe(true);
    expect(
      validateSocietyLaunch({ ...base, members: 33, spendCap: { kind: "usd", amount: 1 } }).ok,
    ).toBe(false);
    expect(
      validateSocietyLaunch({ ...base, members: 33, spendCap: { kind: "usd", amount: 1 } }, true)
        .ok,
    ).toBe(true);
  });

  it("does not start when the cap is malformed", () => {
    const result = validateSocietyLaunch({ ...base, spendCap: { kind: "usd", amount: 0 } });
    expect(result.ok).toBe(false);
    expect(result.reason).toContain("spend cap");
  });
});
