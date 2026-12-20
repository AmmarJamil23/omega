import type { SocietyBoardEvent, SocietyBoardEventMetadata } from "./society.js";

export type { SocietyBoardEvent, SocietyBoardEventMetadata } from "./society.js";

export const SOCIETY_BOARD_PROTOCOL = "omega-society-board/v1" as const;
export const SOCIETY_BOARD_EVENT_PROTOCOL = "omega-society-tree-event/v0" as const;
export const SOCIETY_BOARD_LINE_CAP = 12;
export const SOCIETY_BOARD_STALL_AFTER_MS = 120_000;
export const SOCIETY_BOARD_NO_PROGRESS_ALARM_AFTER_MS = 600_000;

export type SocietyBoardStatus =
  | "running"
  | "paused"
  | "awaiting_approval"
  | "over_budget"
  | "stalled"
  | "ok"
  | "failed"
  | "stopping"
  | "stopped"
  | "abandoned";
export type SocietyBoardNeed = "failed" | "awaiting_approval" | "over_budget" | "stalled";
export type SocietyBoardGroupBy = "node" | "status" | "role";
export type SocietyBoardApprovalRisk = "low" | "medium" | "high" | "unknown";

export interface SocietyBoardApproval {
  readonly id: string;
  readonly memberId: string;
  readonly fingerprint: string;
  readonly tool: string;
  readonly shape: string;
  readonly risk: SocietyBoardApprovalRisk;
}

export interface SocietyBoardApprovalGroup {
  readonly fingerprint: string;
  readonly tool: string;
  readonly shape: string;
  readonly risk: SocietyBoardApprovalRisk;
  readonly approvalIds: readonly string[];
  readonly memberIds: readonly string[];
  readonly count: number;
}

export interface SocietyBoardAlarm {
  readonly kind: "no_progress";
  readonly since: string;
  readonly at: string;
  readonly elapsedMs: number;
  readonly reason: string;
}

export interface SocietyBoardControl {
  readonly hold: (reason?: string) => void;
}

export interface SocietyBoardLine {
  readonly kind: "delegated" | "progress" | "completed" | "approval" | "control";
  readonly text: string;
  readonly at: string;
}

export interface SocietyBoardSpend {
  readonly tokens: number;
  readonly usd: number;
}

export interface SocietyBoardMember {
  readonly id: string;
  /** The runtime task identity used by the in-process control seam. */
  readonly taskId: string | null;
  readonly nodeId: string;
  readonly role: string | null;
  readonly task: string | null;
  readonly status: SocietyBoardStatus;
  readonly placement: string | null;
  readonly attempt: number | null;
  readonly steerId: string | null;
  readonly spend: SocietyBoardSpend;
  readonly lines: readonly SocietyBoardLine[];
  readonly needsYouReasons: readonly SocietyBoardNeed[];
  readonly firstEventAt: string;
  readonly lastEventAt: string;
  readonly startedAt: string | null;
  readonly endedAt: string | null;
}

export interface SocietyBoardTotals {
  readonly startedAt: string | null;
  readonly elapsedMs: number;
  readonly tokens: number;
  readonly usd: number;
  readonly spendCapUsd: number | null;
  readonly done: number;
  readonly failed: number;
  readonly members: number;
}

export interface SocietyBoardFilter {
  readonly nodeId?: string;
  readonly role?: string | null;
  readonly status?: SocietyBoardStatus;
  readonly needsYou?: boolean;
  readonly text?: string;
}

export type SocietyBoardFilterInput =
  string | RegExp | SocietyBoardFilter | ((member: SocietyBoardMember) => boolean);

export interface SocietyBoardRollup {
  readonly key: string;
  readonly total: number;
  readonly statuses: Readonly<Partial<Record<SocietyBoardStatus, number>>>;
}

export interface SocietyBoardView {
  readonly rows: readonly SocietyBoardMember[];
  readonly groupBy: SocietyBoardGroupBy;
  readonly totalRows: number;
  readonly hasMore: boolean;
  readonly offset: number;
  readonly swarmAlarm: SocietyBoardAlarm | null;
  readonly rollups: {
    readonly byNode: readonly SocietyBoardRollup[];
    readonly byRole: readonly SocietyBoardRollup[];
    readonly byStatus: readonly SocietyBoardRollup[];
  };
  readonly totals: SocietyBoardTotals;
  readonly needsYou: readonly string[];
  /** The visible data for the Needs-you rail, independent of the table window. */
  readonly needsYouRows: readonly SocietyBoardMember[];
  /** Pending approvals collapsed by their tool, argument shape and risk tier. */
  readonly approvalGroups: readonly SocietyBoardApprovalGroup[];
}

export interface SocietyBoardViewOptions {
  readonly filter?: SocietyBoardFilterInput;
  /** Pin insertion-ordered Needs-you members before the ordinary member stream. */
  readonly needsYouFirst?: boolean;
  readonly groupBy?: SocietyBoardGroupBy;
  readonly offset?: number;
  readonly rows?: number;
}

export interface SocietyBoardModelOptions {
  readonly clock?: () => number;
  readonly now?: () => number;
  readonly stallAfterMs?: number;
  readonly noProgressAlarmAfterMs?: number;
  readonly lineCap?: number;
  readonly spendCapUsd?: number;
  /** Called once when a no-progress episode crosses the alarm threshold. */
  readonly onSwarmAlarm?: (alarm: SocietyBoardAlarm) => void;
  /** When enabled, the first alarm holds admission through the supplied control seam. */
  readonly autoHoldOnNoProgress?: boolean;
  readonly control?: SocietyBoardControl;
}

interface MutableMember {
  id: string;
  taskId: string | null;
  nodeId: string;
  role: string | null;
  task: string | null;
  status: SocietyBoardStatus;
  placement: string | null;
  attempt: number | null;
  steerId: string | null;
  spend: { tokens: number; usd: number };
  lines: SocietyBoardLine[];
  needs: Set<SocietyBoardNeed>;
  firstEventAt: string;
  lastEventAt: string;
  startedAt: string | null;
  endedAt: string | null;
  approvalPending: boolean;
  overBudget: boolean;
}

interface SnapshotMember extends Omit<SocietyBoardMember, "needsYouReasons"> {
  readonly needsYouReasons: readonly SocietyBoardNeed[];
}

export interface SocietyBoardSnapshot {
  readonly protocol: typeof SOCIETY_BOARD_PROTOCOL;
  readonly version: 1;
  readonly options: {
    readonly stallAfterMs: number;
    readonly noProgressAlarmAfterMs?: number;
    readonly lineCap: number;
    readonly spendCapUsd: number | null;
  };
  readonly order: readonly string[];
  readonly members: readonly SnapshotMember[];
  readonly needsYou: readonly string[];
  readonly approvals?: readonly SocietyBoardApproval[];
  readonly lastProgressAt?: string | null;
  readonly swarmAlarm?: SocietyBoardAlarm | null;
  readonly sequenceByRun: readonly (readonly [string, number])[];
  readonly totals: {
    readonly startedAt: string | null;
    readonly tokens: number;
    readonly usd: number;
    readonly spendCapUsd: number | null;
    readonly done: number;
    readonly failed: number;
  };
}

const NEEDS_YOU = new Set<SocietyBoardNeed>([
  "failed",
  "awaiting_approval",
  "over_budget",
  "stalled",
]);

function record(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function normalizedRisk(value: unknown): SocietyBoardApprovalRisk {
  if (value === "low" || value === "medium" || value === "high") return value;
  return "unknown";
}

function normalizedCommand(value: unknown, keepStrings = false): unknown {
  if (typeof value === "string")
    return keepStrings ? value.trim().replace(/\s+/g, " ") : "<string>";
  if (Array.isArray(value)) return value.map((item) => normalizedCommand(item, keepStrings));
  const object = record(value);
  if (object !== undefined) {
    return Object.fromEntries(
      Object.keys(object)
        .sort()
        .map((key) => [key, normalizedCommand(object[key])]),
    );
  }
  if (value === null) return null;
  if (typeof value === "number") return "<number>";
  if (typeof value === "boolean") return "<boolean>";
  if (value === undefined) return "<missing>";
  return `<${typeof value}>`;
}

function stableJson(value: unknown): string {
  if (typeof value === "string") return JSON.stringify(value);
  if (value === null || typeof value === "number" || typeof value === "boolean")
    return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  const object = record(value);
  if (object === undefined) return JSON.stringify(String(value));
  return `{${Object.keys(object)
    .sort()
    .map((key) => `${JSON.stringify(key)}:${stableJson(object[key])}`)
    .join(",")}}`;
}

function approvalSource(value: unknown): Record<string, unknown> {
  const root = record(value) ?? {};
  if (record(root.subject) !== undefined) return record(root.subject)!;
  if (record(root.approval) !== undefined) {
    const approval = record(root.approval)!;
    return record(approval.subject) ?? approval;
  }
  if (record(root.request) !== undefined) return record(root.request)!;
  return root;
}

/**
 * A stable, privacy-preserving approval key. Values in argument objects are reduced to their types, while command
 * strings keep their normalized text; this groups repeated calls without putting a member's path or prompt in the key.
 */
export function societyApprovalFingerprint(value: unknown): SocietyBoardApproval {
  const root = record(value) ?? {};
  const source = approvalSource(value);
  const toolObject = record(source.tool) ?? record(root.tool);
  const tool =
    text(source.toolName) ??
    text(source.tool) ??
    text(toolObject?.toolName) ??
    text(root.toolName) ??
    text(source.label) ??
    text(root.label) ??
    text(source.nodeId) ??
    text(root.nodeId) ??
    "unknown";
  const risk = normalizedRisk(
    source.riskTier ?? source.risk ?? toolObject?.risk ?? root.riskTier ?? root.risk,
  );
  const commandValue = source.command ?? root.command;
  const argvValue = source.argv ?? root.argv;
  const argumentsValue =
    source.arguments ?? source.args ?? source.input ?? root.arguments ?? root.args ?? root.input;
  const shape = stableJson(
    commandValue !== undefined
      ? normalizedCommand(commandValue, true)
      : argvValue !== undefined
        ? normalizedCommand(argvValue, true)
        : normalizedCommand(argumentsValue),
  );
  return {
    id: text(root.approvalId) ?? text(root.interruptId) ?? text(root.id) ?? "",
    memberId: text(root.memberId) ?? text(root.agentId) ?? text(root.taskId) ?? "",
    tool,
    shape,
    risk,
    fingerprint: `${tool}\u0000${risk}\u0000${shape}`,
  };
}

function text(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

function finiteNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function metadataText(
  metadata: SocietyBoardEventMetadata | null | undefined,
  ...keys: string[]
): string | undefined {
  for (const key of keys) {
    const value = metadata?.[key];
    const result = text(value);
    if (result !== undefined) return result;
  }
  return undefined;
}

function metadataNumber(
  metadata: SocietyBoardEventMetadata | null | undefined,
  ...keys: string[]
): number | undefined {
  for (const key of keys) {
    const result = finiteNumber(metadata?.[key]);
    if (result !== undefined) return result;
  }
  return undefined;
}

function eventTime(
  event: SocietyBoardEvent,
  fallback: number,
): { readonly iso: string; readonly ms: number } {
  const ms = Date.parse(event.timestamp);
  if (Number.isFinite(ms)) return { iso: event.timestamp, ms };
  return { iso: new Date(fallback).toISOString(), ms: fallback };
}

function statusKey(status: SocietyBoardStatus): string {
  return status;
}

function rollupKey(group: SocietyBoardGroupBy, member: MutableMember): string {
  if (group === "node") return member.nodeId;
  if (group === "role") return member.role ?? "unassigned";
  return member.status;
}

function cloneMember(member: MutableMember): SocietyBoardMember {
  return {
    id: member.id,
    taskId: member.taskId,
    nodeId: member.nodeId,
    role: member.role,
    task: member.task,
    status: member.status,
    placement: member.placement,
    attempt: member.attempt,
    steerId: member.steerId,
    spend: { ...member.spend },
    lines: member.lines.map((line) => ({ ...line })),
    needsYouReasons: [...member.needs],
    firstEventAt: member.firstEventAt,
    lastEventAt: member.lastEventAt,
    startedAt: member.startedAt,
    endedAt: member.endedAt,
  };
}

function emptyStatusCounts(): Partial<Record<SocietyBoardStatus, number>> {
  return {};
}

function buildRollups(
  members: Iterable<MutableMember>,
  group: SocietyBoardGroupBy,
): SocietyBoardRollup[] {
  const values = new Map<
    string,
    { total: number; statuses: Partial<Record<SocietyBoardStatus, number>> }
  >();
  for (const member of members) {
    const key = rollupKey(group, member);
    const current = values.get(key) ?? { total: 0, statuses: emptyStatusCounts() };
    current.total += 1;
    current.statuses[member.status] = (current.statuses[member.status] ?? 0) + 1;
    values.set(key, current);
  }
  return [...values].map(([key, value]) => ({ key, total: value.total, statuses: value.statuses }));
}

function matches(member: SocietyBoardMember, filter: SocietyBoardFilterInput | undefined): boolean {
  if (filter === undefined) return true;
  if (typeof filter === "function") return filter(member);
  if (typeof filter === "string") {
    const needle = filter.toLowerCase();
    return [
      member.id,
      member.nodeId,
      member.role,
      member.task,
      member.status,
      ...member.lines.map((line) => line.text),
    ].some((value) => value?.toLowerCase().includes(needle));
  }
  if (filter instanceof RegExp) {
    return [
      member.id,
      member.nodeId,
      member.role,
      member.task,
      member.status,
      ...member.lines.map((line) => line.text),
    ].some((value) => value !== null && value !== undefined && filter.test(value));
  }
  if (filter.nodeId !== undefined && member.nodeId !== filter.nodeId) return false;
  if (filter.role !== undefined && member.role !== filter.role) return false;
  if (filter.status !== undefined && member.status !== filter.status) return false;
  if (filter.needsYou !== undefined && member.needsYouReasons.length > 0 !== filter.needsYou)
    return false;
  if (filter.text !== undefined && !matches(member, filter.text)) return false;
  return true;
}

function validCap(value: number | undefined, fallback: number): number {
  return value !== undefined && Number.isFinite(value) && value >= 0 ? Math.floor(value) : fallback;
}

function durationLabel(ms: number): string {
  const seconds = Math.max(0, Math.round(ms / 1_000));
  if (seconds % 60 !== 0) return `${seconds} seconds`;
  const minutes = seconds / 60;
  if (minutes % 60 !== 0) return `${minutes} minute${minutes === 1 ? "" : "s"}`;
  const hours = minutes / 60;
  return `${hours} hour${hours === 1 ? "" : "s"}`;
}

function isProgressEvent(kind: string): boolean {
  const normalized = kind.toLowerCase();
  return (
    normalized === "agent.task.progress" ||
    normalized.endsWith("task.progress") ||
    normalized.endsWith("member.delta") ||
    normalized === "agent.task.completed" ||
    normalized.endsWith("task.completed") ||
    normalized.endsWith("member.completed")
  );
}

/**
 * An incremental, browser-safe fold of the canonical society stream.
 *
 * Applying an event only touches that event's member, its two rollup counters, and its capped line ring.
 * Stall detection is deliberately deferred to `view`, `snapshot`, or `updateStalls`, so a burst of events
 * remains O(1) amortized rather than scanning every member after each append.
 */
export class SocietyBoardModel {
  private readonly membersById = new Map<string, MutableMember>();
  private readonly order: string[] = [];
  private readonly needsYouIds = new Set<string>();
  private readonly nodeStatusCounts = new Map<string, number>();
  private readonly roleStatusCounts = new Map<string, number>();
  private readonly sequenceByRun = new Map<string, number>();
  private readonly memberIdByTaskId = new Map<string, string>();
  private readonly approvalsById = new Map<string, SocietyBoardApproval>();
  private readonly clock: () => number;
  private readonly onSwarmAlarm: ((alarm: SocietyBoardAlarm) => void) | undefined;
  private readonly autoHoldOnNoProgress: boolean;
  private readonly control: SocietyBoardControl | undefined;
  private stallAfterMs: number;
  private noProgressAlarmAfterMs: number;
  private lineCap: number;
  private spendCapUsd: number | null;
  private startedAt: string | null = null;
  private lastProgressAtMs: number | null = null;
  private swarmAlarmState: SocietyBoardAlarm | null = null;
  private totalTokens = 0;
  private totalUsd = 0;
  private done = 0;
  private failed = 0;

  public constructor(options: SocietyBoardModelOptions = {}) {
    this.clock = options.clock ?? options.now ?? Date.now;
    this.onSwarmAlarm = options.onSwarmAlarm;
    this.autoHoldOnNoProgress = options.autoHoldOnNoProgress === true;
    this.control = options.control;
    this.stallAfterMs = validCap(options.stallAfterMs, SOCIETY_BOARD_STALL_AFTER_MS);
    this.noProgressAlarmAfterMs = validCap(
      options.noProgressAlarmAfterMs,
      SOCIETY_BOARD_NO_PROGRESS_ALARM_AFTER_MS,
    );
    this.lineCap = validCap(options.lineCap, SOCIETY_BOARD_LINE_CAP);
    this.spendCapUsd =
      options.spendCapUsd !== undefined && Number.isFinite(options.spendCapUsd)
        ? Math.max(0, options.spendCapUsd)
        : null;
  }

  public get members(): ReadonlyMap<string, SocietyBoardMember> {
    const members = new Map<string, SocietyBoardMember>();
    for (const [id, member] of this.membersById) members.set(id, cloneMember(member));
    return members;
  }

  public get needsYou(): ReadonlySet<string> {
    return this.needsYouIds;
  }

  public get approvalGroups(): readonly SocietyBoardApprovalGroup[] {
    const groups = new Map<string, SocietyBoardApprovalGroup>();
    for (const approval of this.approvalsById.values()) {
      const current = groups.get(approval.fingerprint);
      if (current === undefined) {
        groups.set(approval.fingerprint, {
          fingerprint: approval.fingerprint,
          tool: approval.tool,
          shape: approval.shape,
          risk: approval.risk,
          approvalIds: [approval.id],
          memberIds: [approval.memberId],
          count: 1,
        });
      } else {
        groups.set(approval.fingerprint, {
          ...current,
          approvalIds: [...current.approvalIds, approval.id],
          memberIds: current.memberIds.includes(approval.memberId)
            ? current.memberIds
            : [...current.memberIds, approval.memberId],
          count: current.count + 1,
        });
      }
    }
    return [...groups.values()];
  }

  public get countsByNodeStatus(): ReadonlyMap<string, number> {
    return this.nodeStatusCounts;
  }

  public get countsByRoleStatus(): ReadonlyMap<string, number> {
    return this.roleStatusCounts;
  }

  public get totals(): SocietyBoardTotals {
    this.updateWatchdog();
    return this.currentTotals();
  }

  public get swarmAlarm(): SocietyBoardAlarm | null {
    this.updateWatchdog();
    return this.swarmAlarmState;
  }

  public apply(event: SocietyBoardEvent): this {
    const previousSequence = this.sequenceByRun.get(event.runId);
    if (previousSequence !== undefined && event.sequence <= previousSequence) return this;
    this.sequenceByRun.set(event.runId, event.sequence);

    const metadata = event.metadata;
    const time = eventTime(event, this.clock());
    if (this.startedAt === null || time.ms < Date.parse(this.startedAt)) this.startedAt = time.iso;
    if (this.lastProgressAtMs === null) this.lastProgressAtMs = time.ms;
    if (isProgressEvent(event.kind)) {
      this.lastProgressAtMs = time.ms;
      this.swarmAlarmState = null;
    }
    this.updateSpendCap(metadata);

    const taskId = metadataText(metadata, "taskId");
    const memberId =
      metadataText(metadata, "memberId", "agentId") ??
      (taskId === undefined ? undefined : this.memberIdByTaskId.get(taskId));
    if (memberId === undefined) {
      this.applySwarmEvent(event.kind, metadata);
      return this;
    }

    const member = this.memberFor(memberId, event.nodeId, time.iso);
    if (taskId !== undefined) {
      member.taskId = taskId;
      this.memberIdByTaskId.set(taskId, memberId);
    }
    this.updateMemberIdentity(member, event.nodeId, metadata, time.iso);
    this.applyMemberSpend(member, metadata);

    const kind = event.kind.toLowerCase();
    if (
      kind === "agent.task.delegated" ||
      kind.endsWith("task.assigned") ||
      kind.endsWith("member.assigned")
    ) {
      member.task =
        metadataText(metadata, "objective", "task", "subtask", "subtaskId") ?? member.task;
      member.startedAt ??= time.iso;
      this.setStatus(member, "running");
      this.appendLine(member, "delegated", member.task ?? undefined, time.iso);
    } else if (
      kind === "agent.task.progress" ||
      kind.endsWith("task.progress") ||
      kind.endsWith("member.delta")
    ) {
      this.clearTransientNeeds(member);
      this.setStatus(member, "running");
      this.appendLine(
        member,
        "progress",
        metadataText(metadata, "text", "line", "detail"),
        time.iso,
      );
    } else if (
      kind === "agent.task.completed" ||
      kind.endsWith("task.completed") ||
      kind.endsWith("member.completed")
    ) {
      const ok = metadata?.ok === true || metadata?.success === true;
      const status: SocietyBoardStatus = ok ? "ok" : "failed";
      this.setStatus(member, status);
      member.endedAt = time.iso;
      this.appendLine(
        member,
        "completed",
        metadataText(metadata, "summary", "text", "detail"),
        time.iso,
      );
      if (!ok) this.setNeed(member, "failed", true);
    } else if (kind === "agent.control" || kind.endsWith(".control")) {
      this.applyControl(member, metadata, time.iso);
    } else if (kind.includes("approval")) {
      const decided =
        kind.includes("decided") || kind.includes("resolved") || kind.includes("approved");
      member.approvalPending = !decided;
      this.setStatus(member, decided ? "running" : "awaiting_approval");
      this.setNeed(member, "awaiting_approval", !decided);
      this.applyApproval(member.id, metadata, decided);
      this.appendLine(
        member,
        "approval",
        metadataText(metadata, "text", "reason", "detail") ??
          (decided ? "approval decided" : "approval requested"),
        time.iso,
      );
    } else if (
      kind.includes("budget") ||
      metadata?.overBudget === true ||
      metadata?.budgetExceeded === true
    ) {
      member.overBudget = true;
      this.setStatus(member, "over_budget");
      this.setNeed(member, "over_budget", true);
      this.appendLine(
        member,
        "control",
        metadataText(metadata, "reason", "text", "detail") ?? "over budget",
        time.iso,
      );
    } else {
      const line = metadataText(metadata, "text", "line", "summary", "detail");
      if (line !== undefined) this.appendLine(member, "progress", line, time.iso);
      if (metadata?.awaitingApproval === true) {
        member.approvalPending = true;
        this.setStatus(member, "awaiting_approval");
        this.setNeed(member, "awaiting_approval", true);
      }
    }

    member.lastEventAt = time.iso;
    this.refreshNeeds(member);
    return this;
  }

  /** Adds a member discovered in a society start, bid, or roster frame without inventing a task event. */
  public ensureMember(
    id: string,
    nodeId: string,
    metadata: SocietyBoardEventMetadata | null | undefined = undefined,
    at = new Date(this.clock()).toISOString(),
  ): this {
    const member = this.memberFor(id, nodeId, at);
    this.updateMemberIdentity(member, nodeId, metadata, at);
    this.refreshNeeds(member);
    return this;
  }

  public updateStalls(now = this.clock()): void {
    for (const member of this.membersById.values()) {
      if (member.status !== "running" && member.status !== "stalled") continue;
      const last = Date.parse(member.lastEventAt);
      if (!Number.isFinite(last) || now - last < this.stallAfterMs) continue;
      this.setStatus(member, "stalled");
      this.setNeed(member, "stalled", true);
    }
  }

  /** Evaluate member stalls and the swarm-wide no-progress alarm at a caller-chosen clock instant. */
  public updateWatchdog(now = this.clock()): SocietyBoardAlarm | null {
    this.updateStalls(now);
    const active = [...this.membersById.values()].some(
      (member) =>
        member.status === "running" || member.status === "stalled" || member.status === "stopping",
    );
    if (!active || this.lastProgressAtMs === null) {
      this.swarmAlarmState = null;
      return null;
    }
    const elapsedMs = now - this.lastProgressAtMs;
    if (elapsedMs < this.noProgressAlarmAfterMs) {
      this.swarmAlarmState = null;
      return null;
    }
    if (this.swarmAlarmState !== null) return this.swarmAlarmState;

    const alarm: SocietyBoardAlarm = {
      kind: "no_progress",
      since: new Date(this.lastProgressAtMs).toISOString(),
      at: new Date(now).toISOString(),
      elapsedMs,
      reason: `no member made progress for ${durationLabel(this.noProgressAlarmAfterMs)}`,
    };
    this.swarmAlarmState = alarm;
    try {
      this.onSwarmAlarm?.(alarm);
    } catch {
      // An alarm observer is diagnostic; it must not make board replay fail.
    }
    if (this.autoHoldOnNoProgress) {
      try {
        this.control?.hold(alarm.reason);
      } catch {
        // A control adapter is best effort; the alarm remains visible to the operator.
      }
    }
    return alarm;
  }

  public view(options: SocietyBoardViewOptions = {}): SocietyBoardView {
    const swarmAlarm = this.updateWatchdog();
    const offset = Math.max(0, Math.floor(options.offset ?? 0));
    const limit =
      options.rows === undefined ? this.order.length : Math.max(0, Math.floor(options.rows));
    const rows: SocietyBoardMember[] = [];
    const needsYouRows: SocietyBoardMember[] = [];
    let totalRows = 0;
    const ids = options.needsYouFirst
      ? [...this.needsYouIds, ...this.order.filter((id) => !this.needsYouIds.has(id))]
      : this.order;
    for (const id of ids) {
      const member = this.membersById.get(id);
      if (member === undefined) continue;
      const visible = cloneMember(member);
      if (member.needs.size > 0) needsYouRows.push(visible);
      if (!matches(visible, options.filter)) continue;
      if (totalRows >= offset && rows.length < limit) rows.push(visible);
      totalRows += 1;
    }
    const groupBy = options.groupBy ?? "node";
    return {
      rows,
      groupBy,
      totalRows,
      hasMore: offset + rows.length < totalRows,
      offset,
      swarmAlarm,
      rollups: {
        byNode: buildRollups(this.membersById.values(), "node"),
        byRole: buildRollups(this.membersById.values(), "role"),
        byStatus: buildRollups(this.membersById.values(), "status"),
      },
      totals: this.currentTotals(),
      needsYou: [...this.needsYouIds],
      needsYouRows,
      approvalGroups: this.approvalGroups,
    };
  }

  public snapshot(): SocietyBoardSnapshot {
    const swarmAlarm = this.updateWatchdog();
    return {
      protocol: SOCIETY_BOARD_PROTOCOL,
      version: 1,
      options: {
        stallAfterMs: this.stallAfterMs,
        noProgressAlarmAfterMs: this.noProgressAlarmAfterMs,
        lineCap: this.lineCap,
        spendCapUsd: this.spendCapUsd,
      },
      order: [...this.order],
      members: this.order.flatMap((id) => {
        const member = this.membersById.get(id);
        if (member === undefined) return [];
        const clone = cloneMember(member);
        return [{ ...clone, needsYouReasons: [...member.needs] }];
      }),
      needsYou: [...this.needsYouIds],
      approvals: [...this.approvalsById.values()],
      lastProgressAt:
        this.lastProgressAtMs === null ? null : new Date(this.lastProgressAtMs).toISOString(),
      swarmAlarm,
      sequenceByRun: [...this.sequenceByRun],
      totals: {
        startedAt: this.startedAt,
        tokens: this.totalTokens,
        usd: this.totalUsd,
        spendCapUsd: this.spendCapUsd,
        done: this.done,
        failed: this.failed,
      },
    };
  }

  public restore(snapshot: SocietyBoardSnapshot): this {
    if (snapshot.protocol !== SOCIETY_BOARD_PROTOCOL || snapshot.version !== 1) {
      throw new Error("Unsupported SocietyBoardModel snapshot");
    }
    this.membersById.clear();
    this.order.length = 0;
    this.needsYouIds.clear();
    this.nodeStatusCounts.clear();
    this.roleStatusCounts.clear();
    this.approvalsById.clear();
    this.sequenceByRun.clear();
    this.memberIdByTaskId.clear();
    this.stallAfterMs = validCap(snapshot.options.stallAfterMs, SOCIETY_BOARD_STALL_AFTER_MS);
    this.noProgressAlarmAfterMs = validCap(
      snapshot.options.noProgressAlarmAfterMs,
      SOCIETY_BOARD_NO_PROGRESS_ALARM_AFTER_MS,
    );
    this.lineCap = validCap(snapshot.options.lineCap, SOCIETY_BOARD_LINE_CAP);
    this.spendCapUsd = snapshot.options.spendCapUsd;
    this.startedAt = snapshot.totals.startedAt;
    const restoredProgressAt =
      snapshot.lastProgressAt === null || snapshot.lastProgressAt === undefined
        ? NaN
        : Date.parse(snapshot.lastProgressAt);
    this.lastProgressAtMs = Number.isFinite(restoredProgressAt) ? restoredProgressAt : null;
    this.swarmAlarmState = snapshot.swarmAlarm ?? null;
    this.totalTokens = snapshot.totals.tokens;
    this.totalUsd = snapshot.totals.usd;
    this.done = snapshot.totals.done;
    this.failed = snapshot.totals.failed;

    for (const entry of snapshot.sequenceByRun) this.sequenceByRun.set(entry[0], entry[1]);
    for (const approval of snapshot.approvals ?? [])
      this.approvalsById.set(approval.id, { ...approval });
    for (const id of snapshot.order) this.order.push(id);
    for (const source of snapshot.members) {
      const member: MutableMember = {
        ...source,
        spend: { ...source.spend },
        lines: source.lines.map((line) => ({ ...line })),
        needs: new Set(source.needsYouReasons),
        approvalPending: source.needsYouReasons.includes("awaiting_approval"),
        overBudget: source.needsYouReasons.includes("over_budget"),
      };
      this.membersById.set(member.id, member);
      if (member.taskId !== null) this.memberIdByTaskId.set(member.taskId, member.id);
      this.incrementCount(this.nodeStatusCounts, member.nodeId, member.status);
      this.incrementCount(this.roleStatusCounts, member.role ?? "unassigned", member.status);
    }
    for (const id of snapshot.needsYou) this.needsYouIds.add(id);
    return this;
  }

  public static restore(
    snapshot: SocietyBoardSnapshot,
    options: SocietyBoardModelOptions = {},
  ): SocietyBoardModel {
    return new SocietyBoardModel(options).restore(snapshot);
  }

  private memberFor(id: string, nodeId: string, at: string): MutableMember {
    const existing = this.membersById.get(id);
    if (existing !== undefined) return existing;
    const member: MutableMember = {
      id,
      taskId: null,
      nodeId,
      role: null,
      task: null,
      status: "running",
      placement: null,
      attempt: null,
      steerId: null,
      spend: { tokens: 0, usd: 0 },
      lines: [],
      needs: new Set(),
      firstEventAt: at,
      lastEventAt: at,
      startedAt: at,
      endedAt: null,
      approvalPending: false,
      overBudget: false,
    };
    this.membersById.set(id, member);
    this.order.push(id);
    this.incrementCount(this.nodeStatusCounts, nodeId, member.status);
    this.incrementCount(this.roleStatusCounts, "unassigned", member.status);
    return member;
  }

  private updateMemberIdentity(
    member: MutableMember,
    nodeId: string,
    metadata: SocietyBoardEventMetadata | null | undefined,
    at: string,
  ): void {
    if (nodeId !== member.nodeId) {
      this.incrementCount(this.nodeStatusCounts, member.nodeId, member.status, -1);
      member.nodeId = nodeId;
      this.incrementCount(this.nodeStatusCounts, member.nodeId, member.status);
    }
    const taskId = metadataText(metadata, "taskId");
    if (taskId !== undefined) {
      member.taskId = taskId;
      this.memberIdByTaskId.set(taskId, member.id);
    }
    const role = metadataText(metadata, "role", "team", "squad");
    if (role !== undefined && role !== member.role) {
      this.incrementCount(this.roleStatusCounts, member.role ?? "unassigned", member.status, -1);
      member.role = role;
      this.incrementCount(this.roleStatusCounts, member.role, member.status);
    }
    const placement = metadataText(metadata, "placement", "driver", "host");
    if (placement !== undefined) member.placement = placement;
    const attempt = metadataNumber(metadata, "attempt");
    if (attempt !== undefined) member.attempt = attempt;
    const steerId = metadataText(metadata, "steerId");
    if (steerId !== undefined) member.steerId = steerId;
    member.lastEventAt = at;
  }

  private applyMemberSpend(
    member: MutableMember,
    metadata: SocietyBoardEventMetadata | null | undefined,
  ): void {
    const tokens = metadataNumber(metadata, "tokensDelta", "tokenDelta", "tokens");
    const usd = metadataNumber(metadata, "usdDelta", "costUsd", "spendUsd", "usd");
    if (tokens !== undefined && tokens >= 0) {
      member.spend.tokens += tokens;
      this.totalTokens += tokens;
    }
    if (usd !== undefined && usd >= 0) {
      member.spend.usd += usd;
      this.totalUsd += usd;
    }
    if (metadata?.overBudget === true || metadata?.budgetExceeded === true)
      member.overBudget = true;
  }

  private applyApproval(
    memberId: string,
    metadata: SocietyBoardEventMetadata | null | undefined,
    decided: boolean,
  ): void {
    const source = { ...(metadata ?? {}), memberId };
    const approval = societyApprovalFingerprint(source);
    const id = approval.id || memberId;
    if (decided) {
      if (approval.id !== "") this.approvalsById.delete(id);
      else
        for (const [approvalId, pending] of this.approvalsById)
          if (pending.memberId === memberId) this.approvalsById.delete(approvalId);
      return;
    }
    this.approvalsById.set(id, { ...approval, id, memberId });
  }

  private applySwarmEvent(
    kind: string,
    metadata: SocietyBoardEventMetadata | null | undefined,
  ): void {
    if (
      kind.toLowerCase().includes("budget") ||
      metadata?.overBudget === true ||
      metadata?.budgetExceeded === true
    ) {
      this.spendCapUsd ??= metadataNumber(metadata, "budgetUsd", "spendCapUsd", "capUsd") ?? null;
    }
  }

  private applyControl(
    member: MutableMember,
    metadata: SocietyBoardEventMetadata | null | undefined,
    at: string,
  ): void {
    const action = metadataText(metadata, "action", "control")?.toLowerCase();
    if (action === "paused") this.setStatus(member, "paused");
    else if (action === "resumed" || action === "released") {
      member.approvalPending = false;
      this.setNeed(member, "awaiting_approval", false);
      this.clearTransientNeeds(member);
      this.setStatus(member, "running");
    } else if (action === "stopping") this.setStatus(member, "stopping");
    else if (action === "stopped") this.setStatus(member, "stopped");
    else if (action === "abandoned") {
      this.setStatus(member, "abandoned");
      this.setNeed(member, "failed", true);
    } else if (action === "steered")
      member.steerId = metadataText(metadata, "steerId", "id") ?? member.steerId;
    this.appendLine(
      member,
      "control",
      metadataText(metadata, "text", "note", "reason") ?? action ?? "control",
      at,
    );
  }

  private updateSpendCap(metadata: SocietyBoardEventMetadata | null | undefined): void {
    const cap = metadataNumber(metadata, "budgetUsd", "spendCapUsd", "capUsd");
    if (cap !== undefined && cap >= 0) this.spendCapUsd = cap;
  }

  private clearTransientNeeds(member: MutableMember): void {
    member.approvalPending = false;
    this.setNeed(member, "awaiting_approval", false);
    if (!member.overBudget) this.setNeed(member, "over_budget", false);
    this.setNeed(member, "stalled", false);
  }

  private setStatus(member: MutableMember, status: SocietyBoardStatus): void {
    if (member.status === status) return;
    this.incrementCount(this.nodeStatusCounts, member.nodeId, member.status, -1);
    this.incrementCount(this.roleStatusCounts, member.role ?? "unassigned", member.status, -1);
    if (member.status === "ok") this.done -= 1;
    if (member.status === "failed") this.failed -= 1;
    member.status = status;
    this.incrementCount(this.nodeStatusCounts, member.nodeId, status);
    this.incrementCount(this.roleStatusCounts, member.role ?? "unassigned", status);
    if (status === "ok") this.done += 1;
    if (status === "failed") this.failed += 1;
  }

  private setNeed(member: MutableMember, reason: SocietyBoardNeed, present: boolean): void {
    if (present) member.needs.add(reason);
    else member.needs.delete(reason);
    if (member.needs.size > 0) this.needsYouIds.add(member.id);
    else this.needsYouIds.delete(member.id);
  }

  private refreshNeeds(member: MutableMember): void {
    if (member.status === "failed" || member.status === "abandoned")
      this.setNeed(member, "failed", true);
    if (member.approvalPending) this.setNeed(member, "awaiting_approval", true);
    if (member.overBudget) this.setNeed(member, "over_budget", true);
    if (member.status !== "stalled") this.setNeed(member, "stalled", false);
    if (!NEEDS_YOU.has(member.status as SocietyBoardNeed)) {
      if (member.status !== "failed" && member.status !== "abandoned")
        this.setNeed(member, "failed", false);
    }
  }

  private appendLine(
    member: MutableMember,
    kind: SocietyBoardLine["kind"],
    line: string | undefined,
    at: string,
  ): void {
    if (line === undefined || this.lineCap === 0) return;
    member.lines.push({ kind, text: line, at });
    if (member.lines.length > this.lineCap)
      member.lines.splice(0, member.lines.length - this.lineCap);
  }

  private incrementCount(
    map: Map<string, number>,
    group: string,
    status: SocietyBoardStatus,
    delta = 1,
  ): void {
    const key = `${group}:${statusKey(status)}`;
    const next = (map.get(key) ?? 0) + delta;
    if (next <= 0) map.delete(key);
    else map.set(key, next);
  }

  private currentTotals(): SocietyBoardTotals {
    const now = this.clock();
    const startedMs = this.startedAt === null ? NaN : Date.parse(this.startedAt);
    return {
      startedAt: this.startedAt,
      elapsedMs: Number.isFinite(startedMs) ? Math.max(0, now - startedMs) : 0,
      tokens: this.totalTokens,
      usd: this.totalUsd,
      spendCapUsd: this.spendCapUsd,
      done: this.done,
      failed: this.failed,
      members: this.membersById.size,
    };
  }
}
