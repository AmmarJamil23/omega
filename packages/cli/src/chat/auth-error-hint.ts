/**
 * Turn a raw provider failure into an actionable message. Common auth, plan, provider, and network
 * failures each get one plain line of "what happened" plus the ONE fix action. Raw provider
 * details are withheld: redacting free text cannot reliably delimit a multi-word secret.
 */

/** Closed set shared by the decorator, gateway and notification policy. */
export const CLASSIFIED_TURN_FAILURE_HEADLINES = Object.freeze({
  revoked: "Message failed: this OAuth session was revoked or replaced.",
  auth: "Message failed: the AI provider rejected the current credential.",
  usage: "Message failed: your provider plan's usage limit has been reached.",
  quota: "Message failed: your provider account is out of credit.",
  rate: "Message failed: the AI provider is rate-limiting or overloaded right now.",
  temporary: "Message failed: the AI provider hit a temporary request error.",
  safety: "Message failed: blocked by the AI provider's safety policy.",
  stalled: "Message failed: the model stream stalled before finishing.",
  network: "Message failed: couldn't reach the AI provider."
} as const);

export type ClassifiedTurnFailureHeadline = (typeof CLASSIFIED_TURN_FAILURE_HEADLINES)[keyof typeof CLASSIFIED_TURN_FAILURE_HEADLINES];

/** Exact first-line membership only: neither a raw suffix nor a details line grants classification. */
export function classifiedTurnFailureHeadline(firstLine: string): ClassifiedTurnFailureHeadline | undefined {
  return Object.values(CLASSIFIED_TURN_FAILURE_HEADLINES).find((headline) => headline === firstLine);
}

/** True when `code` appears as a whole number, not inside a port or an id (`:52999` is not a 529). */
function hasStatusCode(message: string, code: string): boolean {
  return new RegExp(`(^|[^0-9])${code}([^0-9]|$)`).test(message);
}

/** True when a turn-error message looks like a provider AUTH failure (401 / invalid credentials). */
export function isAuthError(message: string): boolean {
  const m = message.toLowerCase();
  return (
    hasStatusCode(m, "401") ||
    m.includes("authentication_error") ||
    m.includes("invalid authentication") ||
    m.includes("invalid api key") ||
    m.includes("unauthorized") ||
    m.includes("invalid x-api-key")
  );
}

/** True when OAuth was explicitly invalidated, rather than merely rejected as an unknown 401. */
export function isRevokedOAuthError(message: string): boolean {
  const m = message.toLowerCase();
  return (
    m.includes("token_revoked") ||
    m.includes("invalidated oauth token") ||
    m.includes("oauth token revoked") ||
    m.includes("oauth session revoked")
  );
}

/** True when a subscription/account usage window is exhausted until a provider reset. */
export function isUsageLimitError(message: string): boolean {
  const m = message.toLowerCase();
  return (
    m.includes("usage_limit_reached") ||
    m.includes("usage limit reached") ||
    m.includes("usage limit has been reached") ||
    m.includes("plan usage limit")
  );
}

/** True when account-level quota or credit is exhausted (an immediate retry won't help). */
export function isQuotaError(message: string): boolean {
  const m = message.toLowerCase();
  return (
    isUsageLimitError(message) ||
    m.includes("insufficient_quota") ||
    m.includes("insufficient quota") ||
    m.includes("exceeded your current quota") ||
    m.includes("quota exhausted") ||
    m.includes("quota_exhausted") ||
    m.includes("out of credit") ||
    m.includes("credit balance") ||
    m.includes("billing") ||
    m.includes("payment required") ||
    hasStatusCode(m, "402")
  );
}

/** True when the provider is rate-limiting or overloaded (transient — waiting helps). */
export function isRateLimitError(message: string): boolean {
  const m = message.toLowerCase();
  return (
    hasStatusCode(m, "429") ||
    m.includes("rate limit") ||
    m.includes("rate-limit") ||
    m.includes("rate_limit") ||
    m.includes("too many requests") ||
    m.includes("overloaded") ||
    hasStatusCode(m, "503") ||
    hasStatusCode(m, "529") ||
    m.includes("service unavailable") ||
    m.includes("temporarily unavailable")
  );
}

/** True when the provider says the request hit a temporary processing error. */
export function isTemporaryProviderRequestError(message: string): boolean {
  const m = message.toLowerCase();
  return (
    m.includes("retry your request") ||
    (m.includes("error occurred while processing your request") && m.includes("request id"))
  );
}

/** True when the provider blocked the message under its safety, cyber, or content policy (M10K-005). */
export function isSafetyRefusalError(message: string): boolean {
  const m = message.toLowerCase();
  return (
    m.includes("cyber safeguards") ||
    m.includes("claude refusal") ||
    m.includes("safety policy") ||
    m.includes("safety filter") ||
    m.includes("content_policy") ||
    m.includes("content policy") ||
    m.includes("content_filter") ||
    m.includes("usage policy") ||
    m.includes("flagged this message") ||
    m.includes("blocked by safety") ||
    /\brefusal\s*\(/i.test(message)
  );
}

/** True when a streaming model response stalled before completing (M10K-005). */
export function isStreamStallError(message: string): boolean {
  const m = message.toLowerCase();
  return (
    m.includes("stream stalled") ||
    m.includes("model stream stalled") ||
    m.includes("stalled while")
  );
}

/** True when the failure never reached the provider (DNS/socket/timeout — a local network problem). */
export function isNetworkError(message: string): boolean {
  const m = message.toLowerCase();
  return (
    isStreamStallError(message) ||
    m.includes("econnrefused") ||
    m.includes("econnreset") ||
    m.includes("etimedout") ||
    m.includes("enotfound") ||
    m.includes("eai_again") ||
    m.includes("epipe") ||
    m.includes("fetch failed") ||
    m.includes("socket hang up") ||
    m.includes("network error") ||
    m.includes("network timeout") ||
    m.includes("network failure") ||
    m.includes("timed out")
  );
}

export interface ProviderTurnDiagnostic {
  readonly route: string;
  readonly status: number;
  readonly cause: string;
  readonly next: string;
}

function ownErrorField(error: unknown, key: string): unknown {
  if (error === null || typeof error !== "object") return undefined;
  try {
    return Object.prototype.hasOwnProperty.call(error, key) ? (error as Record<string, unknown>)[key] : undefined;
  } catch {
    return undefined;
  }
}

function providerStatus(error: unknown, message: string): number | undefined {
  for (const key of ["status", "statusCode", "httpStatus"]) {
    const value = ownErrorField(error, key);
    if (typeof value === "number" && Number.isInteger(value) && value >= 100 && value <= 599) return value;
  }
  const match = /\b(?:failed|status(?: code)?)\s*[:=]?\s*(\d{3})\b/iu.exec(message);
  return match === null ? undefined : Number(match[1]);
}

function providerRoute(error: unknown, message: string): string {
  const explicit = ["route", "providerId", "provider", "id"]
    .map((key) => ownErrorField(error, key))
    .find((value): value is string => typeof value === "string" && value.trim().length > 0);
  const fromMessage = /^Model provider\s+(.+?)\s+failed:/iu.exec(message)?.[1];
  const raw = (explicit ?? fromMessage ?? "unknown").trim().replace(/\s+/g, " ");
  const url = /(?:^|:)(https?):\/\/([^/?#\s]+)([^?#\s]*)/iu.exec(raw);
  if (url !== null) {
    const host = url[2]?.replace(/^[^@]*@/u, "[redacted]@") ?? "unknown";
    return `${url[1]}://${host}`.slice(0, 100);
  }
  const safeRoute = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,99}$/u.exec(raw.replace(/[?#].*$/u, ""));
  return safeRoute?.[0] ?? "custom";
}

function providerDiagnosticCause(status: number, message: string): Pick<ProviderTurnDiagnostic, "cause" | "next"> {
  if (isRevokedOAuthError(message) || isAuthError(message) || status === 401) {
    return { cause: "authentication", next: "reauthenticate with /login or check the API key" };
  }
  if (status === 403) {
    return { cause: "access_denied", next: "check provider entitlement or workspace policy" };
  }
  if (isUsageLimitError(message)) {
    return { cause: "usage_limit", next: "wait for the usage window to reset or switch providers" };
  }
  if (isQuotaError(message) || status === 402) {
    return { cause: "quota", next: "top up provider credit or switch providers" };
  }
  if (isRateLimitError(message) || status === 429 || status === 503 || status === 529) {
    return { cause: "rate_limit", next: "wait for the provider to recover, then resend" };
  }
  if (isNetworkError(message)) {
    return { cause: "network", next: "check the endpoint and network, then resend" };
  }
  if (status === 404) {
    return { cause: "model_or_endpoint_not_found", next: "check the model name and base URL" };
  }
  if (status === 400 || status === 422) {
    return { cause: "invalid_request", next: "check the request and provider configuration" };
  }
  if (isTemporaryProviderRequestError(message) || status === 408 || status >= 500) {
    return { cause: "temporary_provider_error", next: "retry after checking provider status" };
  }
  return { cause: "provider_error", next: "check the provider status and base URL" };
}

/**
 * Build a small, safe diagnosis from typed HTTP metadata and the provider route prefix.
 * Provider response bodies stay withheld; only the status, route label and a fixed action cross
 * the terminal boundary. This also works for custom providers because it does not use a vendor list.
 */
export function providerTurnDiagnostic(error: unknown): string | undefined {
  const message = error instanceof Error ? error.message : typeof error === "string" ? error : String(error ?? "");
  const status = providerStatus(error, message);
  if (status === undefined) return undefined;
  const classification = providerDiagnosticCause(status, message);
  const diagnostic: ProviderTurnDiagnostic = {
    route: providerRoute(error, message),
    status,
    ...classification
  };
  return `Diagnosis: route=${diagnostic.route} · status=HTTP ${diagnostic.status} · cause=${diagnostic.cause} · next=${diagnostic.next}`;
}

function withDetails(lines: readonly string[]): string {
  return [...lines, "Details withheld."].join("\n");
}

/**
 * Decorate a turn-error message: what happened in plain words first, the one fix action second,
 * and the withholding notice last. Unclassified errors keep the existing model-selection action.
 */
export function decorateTurnError(message: string): string {
  if (isRevokedOAuthError(message)) {
    return withDetails([
      CLASSIFIED_TURN_FAILURE_HEADLINES.revoked,
      "Fix: type /login to sign in again, then resend."
    ]);
  }
  if (isAuthError(message)) {
    return withDetails([
      CLASSIFIED_TURN_FAILURE_HEADLINES.auth,
      "Fix: type /login to sign in again or choose an API key."
    ]);
  }
  if (isSafetyRefusalError(message)) {
    return withDetails([
      CLASSIFIED_TURN_FAILURE_HEADLINES.safety,
      "Fix: revise the prompt to avoid restricted or policy-flagged content."
    ]);
  }
  if (isUsageLimitError(message)) {
    return withDetails([
      CLASSIFIED_TURN_FAILURE_HEADLINES.usage,
      "Fix: wait for the provider's usage window to reset, or switch providers with /login."
    ]);
  }
  if (isQuotaError(message)) {
    return withDetails([
      CLASSIFIED_TURN_FAILURE_HEADLINES.quota,
      "Fix: add credit with your provider, or switch providers with /login."
    ]);
  }
  if (isRateLimitError(message)) {
    return withDetails([
      CLASSIFIED_TURN_FAILURE_HEADLINES.rate,
      "Fix: wait a minute and resend, or switch models with /model."
    ]);
  }
  if (isTemporaryProviderRequestError(message)) {
    return withDetails([
      CLASSIFIED_TURN_FAILURE_HEADLINES.temporary,
      "Fix: resend the request, or switch models with /model if it keeps happening."
    ]);
  }
  if (isStreamStallError(message)) {
    return withDetails([
      CLASSIFIED_TURN_FAILURE_HEADLINES.stalled,
      "Fix: resend the request, or check your connection and provider status."
    ]);
  }
  if (isNetworkError(message)) {
    return withDetails([
      CLASSIFIED_TURN_FAILURE_HEADLINES.network,
      "Fix: check your internet connection and resend."
    ]);
  }
  return withDetails([
    "Message failed.",
    "Use /model to choose another model."
  ]);
}
