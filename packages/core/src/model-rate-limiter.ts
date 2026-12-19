import { forwardedCountTokens } from "./model-token-count.js";
import { OMEGA_MODEL_PROVIDER_PHYSICAL_MAP, OMEGA_MODEL_PROVIDER_SPEND_BINDING, type ModelProvider, type ModelRequest } from "./types.js";
import { modelProviderDeclaration } from "./model-provider-declaration.js";
import { physicalProviderMap } from "./model-provider-physical-map.js";

export interface ModelRateLimiterOptions {
  readonly requestsPerSecond: number;
  /** Token capacity, initially full; defaults to 1 and must be at least 1. */
  readonly burst?: number;
  /** Maximum number of physical requests that may be in flight at once. Defaults to unlimited. */
  readonly maxConcurrentRequests?: number;
  /** Clock in milliseconds; defaults to the monotonic performance clock. */
  readonly now?: () => number;
  /** Wait in milliseconds. Honor the signal to release timer resources on cancellation. */
  readonly sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
}

export interface ModelRateLimiter {
  /** Wait FIFO for one token. Aborted waiters neither consume nor refund tokens. */
  acquire(signal?: AbortSignal): Promise<void>;
  /**
   * Reserve a token and a concurrency slot for one physical request. The returned release function
   * must be called when the request (including its stream) settles.
   */
  lease?: (signal?: AbortSignal) => Promise<() => void>;
}

function sleepFor(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const done = (): void => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal?.addEventListener("abort", done, { once: true });
    if (signal?.aborted) done();
  });
}

/** An in-process, shared token bucket; rate is in requests/second, not tokens/second. */
export function createModelRateLimiter(options: ModelRateLimiterOptions): ModelRateLimiter {
  const { requestsPerSecond, burst = 1, now = () => performance.now(), sleep = sleepFor } = options;
  for (const [name, value] of Object.entries({ requestsPerSecond, burst })) {
    if (!Number.isFinite(value) || value <= 0) throw new RangeError(`${name} must be finite and greater than 0.`);
  }
  if (burst < 1) throw new RangeError("burst must be at least 1 to admit a request.");
  const maxConcurrentRequests = options.maxConcurrentRequests ?? Number.MAX_SAFE_INTEGER;
  if (!Number.isFinite(maxConcurrentRequests) || !Number.isSafeInteger(maxConcurrentRequests) || maxConcurrentRequests < 1) {
    throw new RangeError("maxConcurrentRequests must be a finite positive integer.");
  }
  let tokens = burst;
  let last = now();
  let inFlight = 0;
  let tail = Promise.resolve();
  const slotWaiters: Array<() => void> = [];
  const waitForSlot = (signal?: AbortSignal): Promise<void> => new Promise((resolve, reject) => {
    let waiting = true;
    const waiter = (): void => {
      if (!waiting) return;
      waiting = false;
      signal?.removeEventListener("abort", onAbort);
      resolve();
    };
    const onAbort = (): void => {
      if (!waiting) return;
      waiting = false;
      const index = slotWaiters.indexOf(waiter);
      if (index >= 0) slotWaiters.splice(index, 1);
      reject(signal?.reason);
    };
    slotWaiters.push(waiter);
    signal?.addEventListener("abort", onAbort, { once: true });
    if (signal?.aborted) onAbort();
  });
  const reserve = async (signal?: AbortSignal): Promise<() => void> => {
    if (signal?.aborted) throw signal.reason;
    let onAbort: () => void;
    const aborted = new Promise<never>((_resolve, reject) => {
      onAbort = () => reject(signal?.reason);
      signal?.addEventListener("abort", onAbort, { once: true });
    });
    const work = tail.then(async () => {
      signal?.throwIfAborted();
      if (inFlight >= maxConcurrentRequests) await Promise.race([waitForSlot(signal), aborted]);
      signal?.throwIfAborted();
      for (;;) {
        const current = Math.max(last, now());
        tokens = Math.min(burst, tokens + (current - last) / 1000 * requestsPerSecond);
        last = current;
        if (tokens >= 1) {
          tokens -= 1;
          inFlight += 1;
          let released = false;
          return (): void => {
            if (released) return;
            released = true;
            inFlight -= 1;
            slotWaiters.shift()?.();
          };
        }
        // Round up to avoid sub-millisecond spin; cap at the platform's timer maximum.
        const delay = Math.min(2_147_483_647, Math.max(1, Math.ceil((1 - tokens) / requestsPerSecond * 1000)));
        await Promise.race([sleep(delay, signal), aborted]);
        signal?.throwIfAborted();
      }
    });
    // Keep the queue chained to actual work, not the caller's early cancellation race.
    tail = work.then(() => undefined, () => undefined);
    return Promise.race([work, aborted]).finally(() => signal?.removeEventListener("abort", onAbort));
  };
  return {
    acquire(signal) {
      return reserve(signal).then((release) => {
        release();
      });
    },
    lease: reserve
  };
}

/** Acquire before each physical attempt, including retries in recognized composites.
 * Opaque providers without a physical map are treated as a single request boundary.
 */
export function withModelRateLimit(provider: ModelProvider, limiter: ModelRateLimiter): ModelProvider {
  const map = physicalProviderMap(provider);
  return map === undefined ? rateLimitedLeaf(provider, limiter)
    : map.call(provider, (inner) => withModelRateLimit(inner, limiter));
}

function rateLimitedLeaf(provider: ModelProvider, limiter: ModelRateLimiter): ModelProvider {
  const runLimited = async <T>(request: ModelRequest, run: () => Promise<T>): Promise<T> => {
    const release = limiter.lease !== undefined ? await limiter.lease(request.signal) : undefined;
    if (release === undefined) {
      await limiter.acquire(request.signal);
    }
    try {
      request.signal?.throwIfAborted();
      return await run();
    } finally {
      release?.();
    }
  };
  const wrapped: ModelProvider = {
    id: provider.id,
    get supports() { return provider.supports; },
    get toolResultMedia() { return provider.toolResultMedia; },
    ...modelProviderDeclaration(provider),
    ...forwardedCountTokens(provider),
    ...(provider.honorsMaxOutputTokens !== undefined ? { honorsMaxOutputTokens: provider.honorsMaxOutputTokens } : {}),
    ...(provider.hardBudget !== undefined ? { hardBudget: provider.hardBudget } : {}),
    ...(provider.billing !== undefined ? { billing: provider.billing } : {}),
    ...(provider.smokeContract !== undefined ? { smokeContract: provider.smokeContract } : {}),
    ...(provider[OMEGA_MODEL_PROVIDER_SPEND_BINDING] !== undefined
      ? { [OMEGA_MODEL_PROVIDER_SPEND_BINDING]: provider[OMEGA_MODEL_PROVIDER_SPEND_BINDING] } : {}),
    // Rebuild this leaf directly so composing wrappers cannot recursively remap each other.
    [OMEGA_MODEL_PROVIDER_PHYSICAL_MAP]: (map) => rateLimitedLeaf(map(provider), limiter),
    async generate(request) {
      return runLimited(request, () => provider.generate(request));
    }
  };
  const stream = provider.stream?.bind(provider);
  if (stream !== undefined) wrapped.stream = async function* (request: ModelRequest) {
    const release = limiter.lease !== undefined ? await limiter.lease(request.signal) : undefined;
    if (release === undefined) {
      await limiter.acquire(request.signal);
    }
    try {
      request.signal?.throwIfAborted();
      yield* stream(request);
    } finally {
      release?.();
    }
  };
  return wrapped;
}
