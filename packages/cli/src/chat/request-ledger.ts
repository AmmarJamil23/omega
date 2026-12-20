import { modelListPrice, accrueSpend, ZERO_SPEND, type TraceEvent } from "@omega/core";

/** The user-facing category for one physical model request in the last chat turn. */
export type ChatRequestKind =
  "lead" | "retry" | "failover" | "recovery" | "compaction" | "orchestration tool" | "helper";

/** A redacted, per-request spend row. It contains counts and identifiers, never prompt content. */
export interface ChatRequestLedgerRow {
  readonly kind: ChatRequestKind;
  readonly model: string;
  readonly provider?: string;
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly reasoningTokens?: number;
  readonly cacheReadInputTokens?: number;
  readonly cacheWriteInputTokens?: number;
  readonly costUsd?: number;
}

export interface ChatRequestLedgerTotals {
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly costUsd?: number;
}

interface RunContext {
  readonly kind?: ChatRequestKind;
  requests: Record<string, unknown>[];
  responses: number;
}

const KINDS = new Set<ChatRequestKind>([
  "lead",
  "retry",
  "failover",
  "recovery",
  "compaction",
  "orchestration tool",
  "helper",
]);

/**
 * Projects the model response events in one turn into the physical-request ledger shown by `/cost`.
 * Runtime traces already contain one `model.responded` event per provider response, including side
 * runs, so this avoids treating an aggregated RunOutput as one billable request.
 */
export interface ChatRequestLedgerOptions {
  /**
   * Whether the turn's route is billed at a vendor list price. A plan, gateway or local route is not, so its rows
   * carry only a cost the provider itself reported, never an estimate from the list.
   */
  readonly listPriced?: boolean;
}

export function requestLedgerFromTrace(
  events: readonly TraceEvent[],
  totals?: ChatRequestLedgerTotals,
  options: ChatRequestLedgerOptions = {},
): readonly ChatRequestLedgerRow[] {
  const runs = new Map<string, RunContext>();
  for (const event of events) {
    if (event.kind !== "run.started") continue;
    const data = event.data as Record<string, unknown>;
    const agentId = stringField(data, "agentId");
    const agentName = stringField(data, "agentName");
    const kind = classifyRun(agentId, agentName);
    runs.set(event.runId, {
      ...(kind !== undefined ? { kind } : {}),
      requests: [],
      responses: 0,
    });
  }

  const rows: ChatRequestLedgerRow[] = [];
  for (const event of events) {
    if (event.kind !== "model.requested") continue;
    const context = runs.get(event.runId);
    if (context !== undefined)
      context.requests = [...context.requests, event.data as Record<string, unknown>];
  }
  for (const event of events) {
    if (event.kind !== "model.responded") continue;
    const data = event.data as Record<string, unknown>;
    const context = runs.get(event.runId);
    const request =
      context === undefined
        ? undefined
        : (context.requests[context.responses] ?? context.requests.at(-1));
    const usage = objectField(data, "usage");
    if (usage === undefined) continue;
    const model =
      stringField(data, "responseModel") ??
      stringField(request, "requestModel") ??
      stringField(request, "model") ??
      "unknown";
    const provider = stringField(data, "providerName") ?? stringField(request, "providerId");
    const kind = classifyResponse(data, context?.kind);
    if (context !== undefined) {
      context.responses += 1;
    }
    const inputTokens = count(usage.inputTokens) ?? 0;
    const outputTokens = count(usage.outputTokens) ?? 0;
    const reasoningTokens = count(usage.reasoningTokens);
    const cacheReadInputTokens = count(usage.cacheReadInputTokens);
    const cacheWriteInputTokens = count(usage.cacheWriteInputTokens);
    const providerReportedCost = count(data.providerReportedCost);
    const costUsage = {
      inputTokens,
      outputTokens,
      ...(reasoningTokens !== undefined ? { reasoningTokens } : {}),
      ...(cacheReadInputTokens !== undefined ? { cacheReadInputTokens } : {}),
      ...(cacheWriteInputTokens !== undefined ? { cacheWriteInputTokens } : {}),
    };
    const costUsd =
      providerReportedCost ??
      (options.listPriced === false ? undefined : estimateCost(provider, model, costUsage));
    rows.push({
      kind,
      model,
      ...(provider !== undefined ? { provider } : {}),
      inputTokens,
      outputTokens,
      ...(reasoningTokens !== undefined ? { reasoningTokens } : {}),
      ...(cacheReadInputTokens !== undefined ? { cacheReadInputTokens } : {}),
      ...(cacheWriteInputTokens !== undefined ? { cacheWriteInputTokens } : {}),
      ...(costUsd !== undefined ? { costUsd } : {}),
    });
  }
  return totals === undefined ? rows : reconcileLedger(rows, totals);
}

function reconcileLedger(
  rows: readonly ChatRequestLedgerRow[],
  totals: ChatRequestLedgerTotals,
): readonly ChatRequestLedgerRow[] {
  const inputTokens = rows.reduce((sum, row) => sum + row.inputTokens, 0);
  const outputTokens = rows.reduce((sum, row) => sum + row.outputTokens, 0);
  const missingInput = Math.max(0, totals.inputTokens - inputTokens);
  const missingOutput = Math.max(0, totals.outputTokens - outputTokens);
  const knownCost = rows.reduce((sum, row) => sum + (row.costUsd ?? 0), 0);
  // With no priced row (a plan or gateway route) there is nothing to reconcile dollars against.
  const totalCost = rows.some((row) => row.costUsd !== undefined) ? totals.costUsd : undefined;
  const missingCost = totalCost === undefined ? undefined : Math.max(0, totalCost - knownCost);
  const normalizedRows =
    totalCost !== undefined && knownCost > totalCost && knownCost > 0
      ? rows.map((row) =>
          row.costUsd === undefined
            ? row
            : { ...row, costUsd: (row.costUsd * totalCost) / knownCost },
        )
      : rows;
  if (
    missingInput === 0 &&
    missingOutput === 0 &&
    (missingCost === undefined || missingCost === 0) &&
    normalizedRows === rows
  )
    return rows;
  if (missingInput === 0 && missingOutput === 0 && (missingCost === undefined || missingCost === 0))
    return normalizedRows;
  const residual: ChatRequestLedgerRow = {
    kind: "orchestration tool",
    model: "unattributed",
    inputTokens: missingInput,
    outputTokens: missingOutput,
    ...(missingCost !== undefined ? { costUsd: missingCost } : {}),
  };
  return [...normalizedRows, residual];
}

function classifyRun(
  agentId: string | undefined,
  agentName: string | undefined,
): ChatRequestKind | undefined {
  const text = `${agentId ?? ""} ${agentName ?? ""}`.toLowerCase();
  if (/compact|summar|fold/.test(text)) return "compaction";
  if (/recover|recovery/.test(text)) return "recovery";
  if (/helper|selector|emulat/.test(text)) return "helper";
  if (/society|task.?tree|wide.?research|delegate|orchestrat/.test(text))
    return "orchestration tool";
  return undefined;
}

function classifyResponse(
  data: Record<string, unknown>,
  runKind: ChatRequestKind | undefined,
): ChatRequestKind {
  const explicit = stringField(data, "requestKind") ?? stringField(data, "kind");
  if (explicit !== undefined && KINDS.has(explicit as ChatRequestKind))
    return explicit as ChatRequestKind;
  const router = objectField(data, "modelRouter");
  const attempt = count(router?.attempt);
  if (runKind !== undefined) return runKind;
  if (attempt !== undefined && attempt > 1) return "failover";
  if (count(data.retryAttempt) !== undefined || data.retry === true) return "retry";
  // Every response of the lead's tool loop is the lead's own request; only an explicit marker makes a retry.
  return "lead";
}

function estimateCost(
  provider: string | undefined,
  model: string,
  usage: {
    readonly inputTokens: number;
    readonly outputTokens: number;
    readonly reasoningTokens?: number;
    readonly cacheReadInputTokens?: number;
    readonly cacheWriteInputTokens?: number;
  },
): number | undefined {
  if (provider === undefined) return undefined;
  const price = modelListPrice(`${provider}:${model}`) ?? modelListPrice(model);
  return price === undefined
    ? undefined
    : accrueSpend(ZERO_SPEND, usage, `${provider}:${model}`, { [`${provider}:${model}`]: price })
        .usd;
}

function objectField(
  source: Record<string, unknown> | undefined,
  key: string,
): Record<string, unknown> | undefined {
  const value = source?.[key];
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function stringField(source: Record<string, unknown> | undefined, key: string): string | undefined {
  const value = source?.[key];
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

function count(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : undefined;
}
