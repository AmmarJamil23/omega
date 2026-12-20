import type { SocietyRunBudgetLimits } from "./run-budget.js";

/** A launch cap is deliberately either measured dollars or measured tokens; an unbounded run has no cap. */
export type SocietyLaunchSpendCap =
  | { readonly kind: "usd"; readonly amount: number }
  | { readonly kind: "tokens"; readonly amount: number };

export interface SocietyLaunchTeam {
  readonly name: string;
  readonly members: number;
}

/** The values shown before a society starts. Keep this shape shared by TUI and Studio adapters. */
export interface SocietyLaunchCardInput {
  readonly goal: string;
  readonly teams: readonly SocietyLaunchTeam[];
  readonly members: number;
  readonly concurrency: number;
  readonly placement: string;
  readonly wallClockSeconds: number;
  readonly approvalPolicy: string;
  readonly spendCap?: SocietyLaunchSpendCap;
  readonly largeSwarmThreshold?: number;
}

export interface SocietyLaunchDecision {
  readonly ok: boolean;
  readonly needsExplicitConfirmation: boolean;
  readonly reason?: string;
}

/** Above 32 members, the launch card needs a second, explicit confirmation. */
export const DEFAULT_SOCIETY_LARGE_SWARM_THRESHOLD = 32;

function positiveFinite(value: number | undefined): value is number {
  return value !== undefined && Number.isFinite(value) && value > 0;
}

/**
 * Resolve the card's default cap from the already-bound run budget, then the chat hard budget.
 * Nothing in this helper silently turns an unbounded run into a bounded one: callers must show
 * the required-cap state when both sources are absent.
 */
export function societyLaunchSpendCapFromBudgets(input: {
  readonly runBudget?: SocietyRunBudgetLimits;
  readonly hardBudgetUsd?: number;
}): SocietyLaunchSpendCap | undefined {
  if (positiveFinite(input.runBudget?.costUsd))
    return { kind: "usd", amount: input.runBudget.costUsd };
  if (positiveFinite(input.runBudget?.tokens))
    return { kind: "tokens", amount: input.runBudget.tokens };
  if (positiveFinite(input.hardBudgetUsd)) return { kind: "usd", amount: input.hardBudgetUsd };
  return undefined;
}

function validCap(cap: SocietyLaunchSpendCap | undefined): boolean {
  return cap !== undefined && positiveFinite(cap.amount);
}

/** Validate the preflight card before any provider or worker is started. */
export function validateSocietyLaunch(
  input: SocietyLaunchCardInput,
  explicitConfirmation = false,
): SocietyLaunchDecision {
  const threshold = input.largeSwarmThreshold ?? DEFAULT_SOCIETY_LARGE_SWARM_THRESHOLD;
  const needsExplicitConfirmation = input.members > threshold;
  if (input.goal.trim() === "") {
    return { ok: false, needsExplicitConfirmation, reason: "a goal is required" };
  }
  if (!validCap(input.spendCap)) {
    return {
      ok: false,
      needsExplicitConfirmation,
      reason: "a spend cap is required before the swarm can start",
    };
  }
  if (input.members < 1 || input.concurrency < 1 || input.wallClockSeconds < 1) {
    return {
      ok: false,
      needsExplicitConfirmation,
      reason: "members, concurrency and wall clock must be positive",
    };
  }
  if (needsExplicitConfirmation && !explicitConfirmation) {
    return {
      ok: false,
      needsExplicitConfirmation: true,
      reason: `this swarm has ${input.members} members; type an explicit confirmation to start it`,
    };
  }
  return { ok: true, needsExplicitConfirmation };
}

export function societyLaunchNeedsExplicitConfirmation(
  members: number,
  threshold = DEFAULT_SOCIETY_LARGE_SWARM_THRESHOLD,
): boolean {
  return members > threshold;
}

function spendCapText(cap: SocietyLaunchSpendCap | undefined): string {
  if (cap === undefined) return "REQUIRED — no swarm starts without a cap";
  return cap.kind === "usd" ? `$${cap.amount.toFixed(2)}` : `${cap.amount} tokens`;
}

/** Plain text form used by the TUI transcript and logs; Studio renders the same fields as a card. */
export function renderSocietyLaunchCard(input: SocietyLaunchCardInput): string {
  const threshold = input.largeSwarmThreshold ?? DEFAULT_SOCIETY_LARGE_SWARM_THRESHOLD;
  const teams =
    input.teams.length === 0
      ? "none planned"
      : input.teams.map((team) => `${team.name} (${team.members})`).join(", ");
  const confirmation = societyLaunchNeedsExplicitConfirmation(input.members, threshold)
    ? `type an explicit confirmation (more than ${threshold} members)`
    : "press Enter to confirm";
  return [
    "◇ Start society run?",
    `  goal          ${input.goal.trim() || "(required)"}`,
    `  teams         ${teams}`,
    `  members       ${input.members}`,
    `  concurrency   ${input.concurrency}`,
    `  placement     ${input.placement}`,
    `  wall clock    ${input.wallClockSeconds}s`,
    `  approvals     ${input.approvalPolicy}`,
    `  spend cap     ${spendCapText(input.spendCap)}`,
    `  confirmation   ${confirmation}`,
  ].join("\n");
}
