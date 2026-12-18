import type { MemoryRecord, MemoryScope } from "../types.js";

/** Internal symbol implemented by built-in stores for indexed, paginated live-record lookup. */
export const MEMORY_FIND_LIVE_SYMBOL = Symbol.for("omega.memory.findLive");

export type MemoryBoundedLiveOrder = "asc" | "desc";

export interface MemoryBoundedLiveQuery {
  readonly scope?: MemoryScope;
  readonly sessionId?: string;
  readonly content?: string;
  readonly trimmedContent?: string;
  readonly hasSessionDigest?: boolean;
  readonly ids?: readonly string[];
  readonly identity?: {
    readonly ownerId?: string;
    readonly orgId?: string;
    readonly workspaceId?: string;
    readonly agentId?: string;
    readonly sessionId?: string;
  };
  readonly allTenants?: boolean;
  readonly limit?: number;
  readonly offset?: number;
  readonly order?: MemoryBoundedLiveOrder;
}

export interface MemoryBoundedLivePageWindow {
  readonly limit: number | undefined;
  readonly offset: number;
  readonly order: MemoryBoundedLiveOrder;
}

export const DEFAULT_BOUNDED_FIND_LIVE_PAGE_SIZE = 1024;

function ownValue(target: object, key: string): unknown {
  if (!Object.hasOwn(target, key)) return undefined;
  const desc = Object.getOwnPropertyDescriptor(target, key);
  if (desc === undefined || !Object.hasOwn(desc, "value")) return undefined;
  return desc.value;
}

export function validateBoundedLivePageOptions(query: object): MemoryBoundedLivePageWindow {
  const limit = ownValue(query, "limit");
  if (
    limit !== undefined &&
    (typeof limit !== "number" || !Number.isSafeInteger(limit) || limit <= 0)
  ) {
    throw new TypeError("A memory findLive takes limit as a positive integer.");
  }
  const offset = ownValue(query, "offset");
  if (
    offset !== undefined &&
    (typeof offset !== "number" || !Number.isSafeInteger(offset) || offset < 0)
  ) {
    throw new TypeError("A memory findLive takes offset as a non-negative integer.");
  }
  const order = ownValue(query, "order");
  if (order !== undefined && order !== "asc" && order !== "desc") {
    throw new TypeError("A memory findLive takes order as 'asc' or 'desc'.");
  }
  return {
    limit: limit as number | undefined,
    offset: (offset as number | undefined) ?? 0,
    order: (order as MemoryBoundedLiveOrder | undefined) ?? "asc",
  };
}

export function applyBoundedLiveWindow<T>(
  records: readonly T[],
  page: MemoryBoundedLivePageWindow,
): T[] {
  const ordered = page.order === "desc" ? [...records].reverse() : records;
  if (page.limit !== undefined) {
    return ordered.slice(page.offset, page.offset + page.limit);
  }
  if (page.offset > 0) {
    return ordered.slice(page.offset);
  }
  return page.order === "desc" ? (ordered as T[]) : [...ordered];
}

/**
 * Pages a store's internal `findLive` capability to exhaustion using bounded pages so completeness-critical
 * callers never suffer silent truncation past a single page limit while still avoiding unbounded `list()` scans
 * on built-in stores. Returns `undefined` when the store does not implement `findLive`.
 */
export async function findAllLiveBounded(
  store: object,
  query: Omit<MemoryBoundedLiveQuery, "offset">,
  options?: { readonly pageSize?: number; readonly signal?: AbortSignal },
): Promise<MemoryRecord[] | undefined> {
  const findLive = (store as unknown as Record<symbol, unknown>)[MEMORY_FIND_LIVE_SYMBOL];
  if (typeof findLive !== "function") return undefined;
  const pageSize = options?.pageSize ?? query.limit ?? DEFAULT_BOUNDED_FIND_LIVE_PAGE_SIZE;
  if (!Number.isSafeInteger(pageSize) || pageSize <= 0) {
    throw new TypeError("findAllLiveBounded takes pageSize as a positive integer.");
  }
  const out: MemoryRecord[] = [];
  const seen = new Set<string>();
  let offset = 0;
  for (;;) {
    options?.signal?.throwIfAborted();
    const page = await (
      findLive as (q: MemoryBoundedLiveQuery) => Promise<readonly MemoryRecord[]>
    ).call(store, {
      ...query,
      limit: pageSize,
      offset,
    });
    if (page.length === 0) break;
    let added = 0;
    for (const record of page) {
      if (seen.has(record.id)) continue;
      seen.add(record.id);
      out.push(record);
      added += 1;
    }
    if (added === 0 || page.length < pageSize) break;
    offset += page.length;
  }
  return out;
}
