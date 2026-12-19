import type { Message } from "@omega/core";

/** Keep enough recent turns for conversational continuity without retaining an unbounded prompt. */
export const MAX_LIVE_HISTORY_MESSAGES = 64;

/**
 * Return the number of oldest history entries that can be discarded while keeping a turn boundary.
 * History is only a model-context cache; the durable session transcript remains the source for resume
 * and the transcript pager. Starting at a user entry avoids leaving a dangling tool/assistant exchange.
 */
export function liveHistoryTrimStart(
  history: readonly Message[],
  maxMessages = MAX_LIVE_HISTORY_MESSAGES,
): number {
  const limit = Math.max(2, Math.floor(maxMessages));
  if (history.length <= limit) return 0;
  const candidate = history.length - limit;
  const boundary = history.findIndex(
    (message, index) => index >= candidate && message.role === "user",
  );
  return boundary >= 0 ? boundary : candidate;
}
