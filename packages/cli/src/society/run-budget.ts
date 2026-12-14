import { AsyncLocalStorage } from "node:async_hooks";
/**
 * `omega society run --token-budget <n>` and `--cost-budget-usd <usd>`: one budget for the whole run, on every route.
 *
 * The run's model is wrapped once, before a route runs, so every call of the run counts against it: the roles call,
 * the planning, the members, their peer check-ins, and the merge and join calls. When a call answers:
 *
 * - its tokens are its reported `totalTokens`, else its input, output and reasoning tokens, whatever the model's price.
 *   A call that reports no usage counts about four characters a token over its prompt and answer, unless its model is
 *   free (`billing: "free"`), whose calls count 0. The echo model reports no usage at all, so `omega society run`
 *   refuses `--token-budget` on it ({@link societyRunModelReportsNoUsage}).
 * - its cost is the USD the call reports (`usage.costUsd`), else the call priced as `omega chat` prices a turn
 *   ({@link priceChatTurn}): by the provider's id, the route it declares and the call's whole usage, so cached input,
 *   cache writes and reasoning tokens are charged as the route's vendor lists them, and a route is never priced at
 *   another vendor's price. A free model costs 0, so a cost budget on it is honoured and never reached. A call with
 *   no price of its own (a subscription login, the gateway, a model the list does not price) could not be counted, so
 *   `omega society run` refuses `--cost-budget-usd` there ({@link societyRunModelUnpricedReason}).
 *
 * Once the tokens reach `--token-budget`, or the cost reaches `--cost-budget-usd`, the budget is spent and the run
 * stops:
 *
 * - every call still running is aborted with a {@link SocietyRunBudgetSpentError}, and an answer it gives after
 *   that is neither used nor counted;
 * - every later call is refused with that error before it reaches the model;
 * - {@link SocietyRunBudget.blockReason} returns the stop, so the society tree dispatches no further work.
 *
 * The call that spends the budget finishes and is counted, so a run can go past its budget by that one call. A call
 * is counted when it settles, on `generate` and on `stream` alike, so a call that settles in the same macrotask as the
 * one that spends the budget is counted before the stop or refused: the route's usage counts the same calls as the stop.
 */
import {
  EchoModelProvider,
  estimateRequestTokens, keepInternalCallsOnGenerate,
  modelProviderDeclaration,
  OMEGA_MODEL_PROVIDER_SPEND_BINDING,
  type ContentPart,
  type ModelProvider,
  type ModelRequest,
  type ModelResponse,
  type ModelStreamEvent
} from "@omega/core";
import { formatSessionUsd, priceChatTurn, type TurnUsageTokens } from "../chat/turn-cost.js";

/** The flags that set a society run's budget. */
export type SocietyRunBudgetFlag = "--token-budget" | "--cost-budget-usd";

/** A run's budget: a token limit, a USD limit, or both. */
export interface SocietyRunBudgetLimits {
  readonly tokens?: number;
  readonly costUsd?: number;
}

/** Which budget stopped the run: its flag, what the run had used when it stopped, and the limit. */
export interface SocietyRunBudgetStop {
  readonly flag: SocietyRunBudgetFlag;
  readonly used: number;
  readonly limit: number;
}

/**
 * What `terminatedBy` and the Terminated line say when a budget stopped the run. USD is printed by the chat's
 * {@link formatSessionUsd}: from one cent up with 2 decimals; under one cent rounded to 2 significant digits, trailing
 * zeros dropped; never "$0.00" for a real amount.
 */
export function societyRunBudgetStopText(stop: SocietyRunBudgetStop): string {
  return stop.flag === "--token-budget"
    ? `stopped at the token budget: ${stop.used} of ${stop.limit} tokens used (--token-budget)`
    : `stopped at the cost budget: ${formatSessionUsd(stop.used)} of ${formatSessionUsd(stop.limit)} used (--cost-budget-usd)`;
}

/** The reason a call still running at the stop is aborted with, and what a call after the stop is refused with. */
export class SocietyRunBudgetSpentError extends Error {
  readonly stop: SocietyRunBudgetStop;

  constructor(stop: SocietyRunBudgetStop) {
    super(`Society run ${societyRunBudgetStopText(stop)}. No further model call starts.`);
    this.name = "SocietyRunBudgetSpentError";
    this.stop = stop;
  }
}

/**
 * Why a cost budget could not price the calls of `provider` (run as `--model`'s `modelId`), or `undefined` when it
 * can: the model is free (it costs 0, so the budget is honoured and never reached), or {@link priceChatTurn}, the one
 * function `omega chat` prices a turn with, gives its calls a USD figure. Its reason otherwise, as `/cost` says it: a
 * subscription login is billed by the plan, the gateway's cost of a call is not known per call, and a model the
 * vendor list does not price on that route has no price.
 */
export function societyRunModelUnpricedReason(provider: ModelProvider, modelId: string): string | undefined {
  if (provider.billing === "free") return undefined;
  return priceChatTurn({ providerId: provider.id, usage: { inputTokens: 1, outputTokens: 1 }, model: modelId, route: provider.route })
    ?.unpricedReason;
}

/** True when a cost budget can price the calls of `modelId` on `provider` ({@link societyRunModelUnpricedReason}). */
export function societyRunModelPriced(provider: ModelProvider, modelId: string): boolean {
  return societyRunModelUnpricedReason(provider, modelId) === undefined;
}

/**
 * True when no call of `provider` reports its token usage, so a token budget could never be measured on it: the echo
 * model, which answers with no usage (core's `EchoModelProvider`) and, being free, is not estimated either. A model
 * that bills is estimated when a call reports no usage (`callTokens`), and a free model that reports usage is counted.
 */
export function societyRunModelReportsNoUsage(provider: ModelProvider): boolean {
  return provider.billing === "free" && (provider instanceof EchoModelProvider || provider.id === "echo");
}

export interface SocietyRunBudget {
  readonly limits: SocietyRunBudgetLimits;
  /** `provider`, with every call counted against the budget and stopped by it. */
  wrap(provider: ModelProvider): ModelProvider;
  /** The stop, once the budget is spent. */
  stopped(): SocietyRunBudgetStop | undefined;
  /** The stop's text once the budget is spent, else undefined: the society tree's work-block reason. */
  blockReason(): string | undefined;
  /** Prompt tokens and cost accounted from in-flight calls that aborted before settling. */
  abortedUsage?(): { readonly tokens: number; readonly costUsd: number };
}

function textOf(content: string | ContentPart[] | undefined): string {
  if (content === undefined) return "";
  return typeof content === "string" ? content : JSON.stringify(content);
}

/**
 * A finished call's tokens, and the usage it is priced by: its reported usage, whole (cached input, cache writes and
 * reasoning tokens included), else an estimate for a model that bills (core's society-token-budget rule).
 */
function callTokens(provider: ModelProvider, request: ModelRequest, response: ModelResponse): { total: number; usage: TurnUsageTokens } {
  const usage = response.usage;
  if (usage !== undefined) {
    const total = usage.totalTokens ?? (usage.inputTokens ?? 0) + (usage.outputTokens ?? 0) + (usage.reasoningTokens ?? 0);
    if (total > 0) return { total, usage };
  }
  if (provider.billing === "free") return { total: 0, usage: {} };
  const input = estimateRequestTokens(request.messages ?? [], 0, request.tools ?? []).inputTokens;
  const output = Math.ceil(textOf(response.content).length / 4);
  return { total: input + output, usage: { inputTokens: input, outputTokens: output } };
}

/**
 * A budget over `limits` for a run whose `--model` names `modelId`. A call is priced by the provider that made it (its
 * id and the route it declares, which every wrapper forwards); `modelId` is the chat's `--model` to
 * {@link priceChatTurn}, read only for a provider that names no vendor.
 */
export function createSocietyRunBudget(limits: SocietyRunBudgetLimits, modelId: string): SocietyRunBudget {
  const controller = new AbortController();
  let tokens = 0;
  let costUsd = 0;
  let abortedTokens = 0;
  let abortedCostUsd = 0;
  let stop: SocietyRunBudgetStop | undefined;

  interface Reservation {
    readonly estTokens: number;
    readonly estCostUsd: number;
    readonly promptTokens: number;
    readonly promptCostUsd: number;
  }
  const activeReservations = new Map<symbol, Reservation>();
  let reservedTokens = 0;
  let reservedCostUsd = 0;
  const waiters = new Set<() => void>();

  const wakeWaiters = (): void => {
    for (const wake of waiters) wake();
    waiters.clear();
  };

  const triggerStop = (nextStop: SocietyRunBudgetStop): void => {
    if (stop !== undefined) return;
    stop = nextStop;
    controller.abort(new SocietyRunBudgetSpentError(nextStop));
    wakeWaiters();
  };

  const checkStopCommitted = (): void => {
    if (stop !== undefined) return;
    const totalTokensCommitted = tokens + abortedTokens;
    const totalCostCommitted = costUsd + abortedCostUsd;
    if (limits.tokens !== undefined && tokens >= limits.tokens) {
      triggerStop({ flag: "--token-budget", used: tokens, limit: limits.tokens });
    } else if (limits.tokens !== undefined && totalTokensCommitted >= limits.tokens && abortedTokens > 0) {
      triggerStop({ flag: "--token-budget", used: tokens, limit: limits.tokens });
    } else if (limits.costUsd !== undefined && costUsd >= limits.costUsd) {
      triggerStop({ flag: "--cost-budget-usd", used: costUsd, limit: limits.costUsd });
    } else if (limits.costUsd !== undefined && totalCostCommitted >= limits.costUsd && abortedCostUsd > 0) {
      triggerStop({ flag: "--cost-budget-usd", used: costUsd, limit: limits.costUsd });
    }
  };

  const inFlightStorage = new AsyncLocalStorage<boolean>();

  const releaseReservation = (id: symbol, settled: boolean, accountAborted = true): void => {
    const res = activeReservations.get(id);
    if (res === undefined) return;
    activeReservations.delete(id);
    reservedTokens = Math.max(0, reservedTokens - res.estTokens);
    reservedCostUsd = Math.max(0, reservedCostUsd - res.estCostUsd);
    if (!settled && accountAborted) {
      abortedTokens += res.promptTokens;
      abortedCostUsd += res.promptCostUsd;
      checkStopCommitted();
    }
    wakeWaiters();
  };

  const estimateReservation = (provider: ModelProvider, request: ModelRequest): Reservation => {
    if (societyRunModelReportsNoUsage(provider)) {
      return { estTokens: 0, estCostUsd: 0, promptTokens: 0, promptCostUsd: 0 };
    }
    const promptTokens = estimateRequestTokens(request.messages ?? [], 0, request.tools ?? []).inputTokens;
    const baseOutput = limits.tokens !== undefined
      ? Math.min(512, Math.max(64, Math.floor(limits.tokens / 8)))
      : 512;
    const estOutput = request.maxOutputTokens !== undefined
      ? Math.min(baseOutput, Math.max(0, request.maxOutputTokens))
      : baseOutput;
    const estTokens = promptTokens + estOutput;
    if (provider.billing === "free") {
      return { estTokens, estCostUsd: 0, promptTokens, promptCostUsd: 0 };
    }
    const estCostUsd = priceChatTurn({
      providerId: provider.id,
      usage: { inputTokens: promptTokens, outputTokens: estOutput },
      model: modelId,
      route: provider.route
    })?.usd ?? 0;
    const promptCostUsd = priceChatTurn({
      providerId: provider.id,
      usage: { inputTokens: promptTokens, outputTokens: 0 },
      model: modelId,
      route: provider.route
    })?.usd ?? 0;
    return { estTokens, estCostUsd, promptTokens, promptCostUsd };
  };

  const canAdmitNow = (): boolean => {
    if (stop !== undefined || controller.signal.aborted) return false;
    if (inFlightStorage.getStore() === true) return true;
    const hasInFlight = activeReservations.size > 0;
    const committedTokens = tokens + abortedTokens;
    const committedCost = costUsd + abortedCostUsd;
    if (limits.tokens !== undefined) {
      if (hasInFlight ? committedTokens + reservedTokens >= limits.tokens : committedTokens >= limits.tokens) {
        return false;
      }
    }
    if (limits.costUsd !== undefined) {
      if (hasInFlight ? committedCost + reservedCostUsd >= limits.costUsd : committedCost >= limits.costUsd) {
        return false;
      }
    }
    return true;
  };

  const acquireReservation = async (provider: ModelProvider, request: ModelRequest): Promise<symbol> => {
    for (;;) {
      refuseIfStopped();
      if (request.signal?.aborted) {
        throw request.signal.reason instanceof Error ? request.signal.reason : new Error("Model call aborted.");
      }
      if (canAdmitNow()) {
        const res = estimateReservation(provider, request);
        const token = Symbol("budgetReservation");
        activeReservations.set(token, res);
        reservedTokens += res.estTokens;
        reservedCostUsd += res.estCostUsd;
        return token;
      }
      if (activeReservations.size === 0) {
        checkStopCommitted();
        refuseIfStopped();
      }
      await new Promise<void>((resolve, reject) => {
        const onBudgetStop = (): void => {
          cleanup();
          reject(controller.signal.reason);
        };
        const onCallerAbort = (): void => {
          cleanup();
          reject(request.signal?.reason instanceof Error ? request.signal.reason : new Error("Model call aborted."));
        };
        const onWake = (): void => {
          cleanup();
          resolve();
        };
        const cleanup = (): void => {
          waiters.delete(onWake);
          controller.signal.removeEventListener("abort", onBudgetStop);
          request.signal?.removeEventListener("abort", onCallerAbort);
        };
        waiters.add(onWake);
        controller.signal.addEventListener("abort", onBudgetStop, { once: true });
        request.signal?.addEventListener("abort", onCallerAbort, { once: true });
      });
    }
  };

  const count = (provider: ModelProvider, request: ModelRequest, response: ModelResponse, reservationId?: symbol): void => {
    if (reservationId !== undefined) releaseReservation(reservationId, true);
    const call = callTokens(provider, request, response);
    tokens += call.total;
    costUsd += response.usage?.costUsd
      ?? (provider.billing === "free" ? 0
        : priceChatTurn({ providerId: provider.id, usage: call.usage, model: modelId, route: provider.route })?.usd ?? 0);
    if (stop !== undefined) return;
    if (limits.tokens !== undefined && tokens >= limits.tokens) triggerStop({ flag: "--token-budget", used: tokens, limit: limits.tokens });
    else if (limits.costUsd !== undefined && costUsd >= limits.costUsd) triggerStop({ flag: "--cost-budget-usd", used: costUsd, limit: limits.costUsd });
  };

  const refuseIfStopped = (): void => {
    if (controller.signal.aborted) throw controller.signal.reason;
  };
  const callSignal = (request: ModelRequest): AbortSignal =>
    request.signal === undefined ? controller.signal : AbortSignal.any([request.signal, controller.signal]);

  /** `work`, rejected with the stop as soon as the budget is spent; `onAnswer` runs only for an answer before it. */
  const beforeStop = <T>(work: Promise<T>, onAnswer: (value: T) => void, onAbort?: () => void): Promise<T> =>
    new Promise<T>((resolve, reject) => {
      const signal = controller.signal;
      const onStop = (): void => {
        onAbort?.();
        reject(signal.reason);
      };
      if (signal.aborted) onStop();
      else signal.addEventListener("abort", onStop, { once: true });
      work.then(
        (value) => {
          signal.removeEventListener("abort", onStop);
          if (signal.aborted) {
            onAbort?.();
            return;
          }
          onAnswer(value);
          resolve(value);
        },
        (error: unknown) => {
          signal.removeEventListener("abort", onStop);
          const stoppedBeforeError = signal.aborted;
          onAbort?.();
          reject(stoppedBeforeError ? signal.reason : error);
        }
      );
    });

  async function* budgetedStream(inner: ModelProvider, request: ModelRequest): AsyncIterable<ModelStreamEvent> {
    refuseIfStopped();
    const reservationId = await acquireReservation(inner, request);
    const physical: ModelRequest = { ...request, signal: callSignal(request) };
    let settled = false;
    let streamAborted = false;
    let iterator: AsyncIterator<ModelStreamEvent> | undefined;
    try {
      iterator = inFlightStorage.run(true, () => inner.stream!(physical)[Symbol.asyncIterator]());
      let streamed = "";
      for (;;) {
        // Counted as the step settles, as generate counts its answer: a stop another call makes before this generator
        // resumes cannot leave a finished call uncounted while its answer is still passed on.
        const next = await beforeStop(
          inFlightStorage.run(true, () => iterator!.next()),
          (step) => {
            if (step.done === true) {
              settled = true;
              count(inner, physical, { content: streamed }, reservationId);
            } else if (step.value.kind === "model.stream.completed") {
              settled = true;
              count(inner, physical, step.value.response ?? { content: streamed }, reservationId);
            }
          },
          () => {
            streamAborted = true;
          }
        );
        if (next.done === true) return;
        const event = next.value;
        if (event.kind === "model.stream.completed") {
          yield event;
          return;
        }
        if (event.kind === "model.stream.delta") streamed += textOf(event.content);
        yield event;
      }
    } catch (error) {
      streamAborted = true;
      throw error;
    } finally {
      if (!settled) {
        const abortedBySignalOrError = streamAborted || request.signal?.aborted === true || controller.signal.aborted;
        releaseReservation(reservationId, false, abortedBySignalOrError);
      }
      if (iterator !== undefined) void Promise.resolve(iterator.return?.()).catch(() => undefined);
    }
  }

  return {
    limits,
    wrap(inner: ModelProvider): ModelProvider {
      return keepInternalCallsOnGenerate(inner, {
        id: inner.id,
        get supports() { return inner.supports; },
        get toolResultMedia() { return inner.toolResultMedia; },
        ...(inner.honorsMaxOutputTokens !== undefined ? { honorsMaxOutputTokens: inner.honorsMaxOutputTokens } : {}),
        ...(inner.hardBudget !== undefined ? { hardBudget: inner.hardBudget } : {}),
        ...modelProviderDeclaration(inner),
        ...(inner.billing !== undefined ? { billing: inner.billing } : {}),
        ...(inner.smokeContract !== undefined ? { smokeContract: inner.smokeContract } : {}),
        ...(inner[OMEGA_MODEL_PROVIDER_SPEND_BINDING] !== undefined
          ? { [OMEGA_MODEL_PROVIDER_SPEND_BINDING]: inner[OMEGA_MODEL_PROVIDER_SPEND_BINDING] }
          : {}),
        async generate(request: ModelRequest): Promise<ModelResponse> {
          refuseIfStopped();
          const reservationId = await acquireReservation(inner, request);
          const physical: ModelRequest = { ...request, signal: callSignal(request) };
          let settled = false;
          return await beforeStop(
            inFlightStorage.run(true, () => inner.generate(physical)),
            (response) => {
              settled = true;
              count(inner, physical, response, reservationId);
            },
            () => {
              if (!settled) {
                settled = true;
                releaseReservation(reservationId, false);
              }
            }
          );
        },
        ...(inner.stream !== undefined ? { stream: (request: ModelRequest) => budgetedStream(inner, request) } : {})
      });
    },
    stopped: () => stop,
    blockReason: () => (stop !== undefined ? societyRunBudgetStopText(stop) : undefined),
    abortedUsage: () => ({ tokens: abortedTokens, costUsd: abortedCostUsd })
  };
}
