// A society entry's screen (UX spec §4.15 "Society"): the shared folded-entry screen (FoldedEntryView) with the society
// as the canvas, the frame scrubber and a member's panel. The society is folded from the run's society frames
// (useFrameItems).

import { type ReactElement } from "react";
import { studioSocietyFrameOfFrame, type StudioSocietyFrame } from "@omega/studio-protocol/client";
import type { EntryViewProps } from "../app/EntryView.js";
import { FoldedEntryView, type FoldedKind } from "../tree/FoldedEntryView.js";
import { useFrameItems } from "../tree/useFrameItems.js";
import { laneMembers, SocietyCanvas } from "./SocietyCanvas.js";
import { SocietyPanel } from "./SocietyPanel.js";
import { SocietyScrubber } from "./SocietyScrubber.js";
import { SocietyScreenModel, type SocietyScreenState } from "./society-model.js";
import "./society.css";

const SOCIETY: FoldedKind<StudioSocietyFrame, SocietyScreenState> = {
  kind: "society",
  useItems: (runId, follow) => useFrameItems({
    runId,
    follow,
    mode: "custom",
    read: studioSocietyFrameOfFrame,
    key: (item) => `${item.society}:${item.frame}`,
    same: (a, b) => a.society === b.society && a.frame === b.frame,
  }),
  fold: (items) => new SocietyScreenModel().setItems(items).at(items.length),
  createModel: () => new SocietyScreenModel(),
  order: (state) => laneMembers(state.fold).flatMap((lane) => lane.members.map((member) => member.memberId)),
  words: {
    start: "Run the society to watch it form, member by member.", stopped: "The society's event stream stopped.",
    waiting: "Waiting for the society to start…", none: "This run sent no society events."
  },
  canvas: (state, selectedId, onSelect, empty) => <SocietyCanvas fold={state.fold} board={state.board} boardMembers={state.boardMembers} selectedMemberId={selectedId} onSelect={onSelect} empty={empty} />,
  scrubber: (frames, state, position, live, replaying, onScrub, onReplay, onStopReplay) => (
    <SocietyScrubber frames={frames} fold={state.fold} position={position} live={live} replaying={replaying} onScrub={onScrub} onReplay={onReplay} onStopReplay={onStopReplay} />
  ),
  panel: (memberId, state, position, tab, selectTab, close, runId) => (
    <SocietyPanel
      memberId={memberId}
      fold={state.fold}
      board={state.board}
      boardMembers={state.boardMembers}
      position={position}
      tab={tab}
      selectTab={selectTab}
      close={close}
      {...(runId === undefined ? {} : { runId })}
    />
  )
};

export function SocietyEntryView(props: EntryViewProps): ReactElement {
  return FoldedEntryView({ ...props, view: SOCIETY });
}

/** The preflight data shown before a Studio society run is allowed to start. */
export interface SocietyLaunchCardData {
  readonly goal: string;
  readonly teams: readonly { readonly name: string; readonly members: number }[];
  readonly members: number;
  readonly concurrency: number;
  readonly placement: string;
  readonly wallClockSeconds: number;
  readonly approvalPolicy: string;
  readonly spendCap?: { readonly kind: "usd" | "tokens"; readonly amount: number };
  readonly largeSwarmThreshold?: number;
}

export interface SocietyLaunchCardProps {
  readonly data: SocietyLaunchCardData;
  readonly onConfirm?: () => void;
  readonly onCancel?: () => void;
  /** Large swarms must use the literal confirmation, not an implicit click. */
  readonly confirmationText?: string;
  readonly onConfirmationTextChange?: (value: string) => void;
}

/**
 * A small, framework-free launch card. The parent owns the run mutation; rendering the card
 * never starts a run, and an absent cap is visibly disabled rather than treated as unlimited.
 */
export function SocietyLaunchCard({ data, onConfirm, onCancel, confirmationText = "", onConfirmationTextChange }: SocietyLaunchCardProps): ReactElement {
  const threshold = data.largeSwarmThreshold ?? 32;
  const large = data.members > threshold;
  const capped = data.spendCap !== undefined && data.spendCap.amount > 0;
  const explicitlyConfirmed = !large || confirmationText.trim().toUpperCase() === "CONFIRM";
  const teams = data.teams.length === 0
    ? "none planned"
    : data.teams.map((team) => `${team.name} (${team.members})`).join(", ");
  const cap = capped
    ? data.spendCap!.kind === "usd" ? `$${data.spendCap!.amount.toFixed(2)}` : `${data.spendCap!.amount} tokens`
    : "Required — add a spend cap before starting";
  return (
    <section className="society-launch-card" data-testid="society-launch-card" aria-label="Society launch confirmation">
      <h2>Start society run?</h2>
      <dl>
        <div><dt>Goal</dt><dd>{data.goal || "Required"}</dd></div>
        <div><dt>Teams</dt><dd>{teams}</dd></div>
        <div><dt>Members</dt><dd>{data.members}</dd></div>
        <div><dt>Concurrency</dt><dd>{data.concurrency}</dd></div>
        <div><dt>Placement</dt><dd>{data.placement}</dd></div>
        <div><dt>Wall clock</dt><dd>{data.wallClockSeconds}s</dd></div>
        <div><dt>Approvals</dt><dd>{data.approvalPolicy}</dd></div>
        <div data-testid="society-launch-cap"><dt>Spend cap</dt><dd>{cap}</dd></div>
      </dl>
      {large ? (
        <>
          <p>This run has more than {threshold} members. Type an explicit confirmation to continue.</p>
          <label>
          Type CONFIRM to continue
            <input aria-label="Type CONFIRM to continue" value={confirmationText} onChange={(event) => onConfirmationTextChange?.(event.target.value)} />
          </label>
        </>
      ) : <p>Review these settings before starting.</p>}
      <div>
        <button type="button" onClick={onCancel}>Cancel</button>
        <button type="button" onClick={onConfirm} disabled={!capped || !explicitlyConfirmed}>{large ? "Confirm large swarm" : "Confirm and start"}</button>
      </div>
    </section>
  );
}
