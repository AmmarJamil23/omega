/**
 * Context.dev web search provider.
 *
 * Context.dev exposes ranked web results from a small JSON POST API. Keep the
 * adapter narrow: the provider owns transport and response normalization while
 * the shared web-search tool owns execution and error handling.
 */
import {
  webRequestSignal,
  WEB_REQUEST_TIMEOUT_MS,
  type WebSearchPort,
  type WebSearchResult,
} from "./web-research.js";
import { linkedResults } from "./web-search-results.js";

type ContextFetch = (
  input: string,
  init?: { method?: string; headers?: Record<string, string>; body?: string; signal?: AbortSignal },
) => Promise<{ ok: boolean; status: number; json(): Promise<unknown>; text(): Promise<string> }>;

const CONTEXT_SEARCH_ENDPOINT = "https://api.context.dev/v1/search";
const MAX_QUERY_CHARS = 500;
const MAX_LIMIT = 100;

function resultLimit(value: number | undefined): number {
  return typeof value === "number" && Number.isFinite(value)
    ? Math.min(Math.max(Math.trunc(value), 1), MAX_LIMIT)
    : 5;
}

function resultSnippet(record: Record<string, unknown>): string {
  if (typeof record.description === "string") return record.description;
  if (!Array.isArray(record.highlights)) return "";
  return record.highlights.filter((value): value is string => typeof value === "string").join("\n");
}

export function createContextSearchPort(options: {
  readonly apiKey: string;
  readonly fetchImpl?: ContextFetch;
  readonly endpoint?: string;
  readonly timeoutMs?: number;
}): WebSearchPort {
  const apiKey = options.apiKey.trim();
  if (apiKey.length === 0) {
    throw new Error("createContextSearchPort: apiKey is required (web search is fail-closed).");
  }
  const fetchImpl = options.fetchImpl ?? (globalThis.fetch as unknown as ContextFetch);
  const endpoint = options.endpoint ?? CONTEXT_SEARCH_ENDPOINT;
  const timeoutMs = options.timeoutMs ?? WEB_REQUEST_TIMEOUT_MS;

  return {
    id: "context",
    async search(query, opts) {
      const trimmed = query.trim();
      if (trimmed.length === 0) return [];
      const limit = resultLimit(opts?.count);
      const response = await fetchImpl(endpoint, {
        method: "POST",
        headers: {
          Accept: "application/json",
          Authorization: `Bearer ${apiKey}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          query: trimmed.slice(0, MAX_QUERY_CHARS),
          index: { id: "web" },
          limit,
        }),
        ...webRequestSignal(timeoutMs),
      });

      if (!response.ok) {
        throw new Error(`Context.dev search HTTP ${String(response.status)}`);
      }

      const payload = (await response.json()) as { readonly results?: unknown } | null;
      const results: WebSearchResult[] = [];
      if (Array.isArray(payload?.results)) {
        for (const entry of payload.results) {
          if (
            results.length >= limit ||
            typeof entry !== "object" ||
            entry === null ||
            Array.isArray(entry)
          )
            continue;
          const record = entry as Record<string, unknown>;
          const url = typeof record.url === "string" ? record.url.trim() : "";
          if (url.length === 0) continue;
          const title =
            typeof record.title === "string" && record.title.trim().length > 0 ? record.title : url;
          results.push({ title, url, snippet: resultSnippet(record) });
        }
      }
      return linkedResults(results, limit);
    },
  };
}
