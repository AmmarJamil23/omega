/**
 * Shared classification for self-contained trivial chat turns.
 *
 * Used across `live-controller.ts` (skipping trivial raw-turn FileMemoryStore churn and
 * redundant pre-turn searches) and `deferred-tools-provider.ts` (keeping trivial turns on a
 * minimal token budget with only `tool_search` mounted instead of sending ~12-15k chars of
 * coding/web schemas and heavy verification rubrics).
 */

export const TRIVIAL_CHAT_GREETING_RE =
  /^(?:hi|hello|hey|yo|ping|pong|thanks|thank\s+you|ok|okay|yes|no|sure|cool|great|bye|exit|quit)[!.?]*$/iu;

export const TRIVIAL_CHAT_ARITHMETIC_RE =
  /^(?:turn\s+\d+\s*:\s*)?(?:what(?:'s|\s+is)|calculate|compute|solve)\s+\d+(?:\.\d+)?\s*[+\-*/x×÷]\s*\d+(?:\.\d+)?(?:\s*[?.,!]+)?(?:\s+answer\s+with\s+(?:just|only)\s+the\s+number\.?)?$/iu;

/** Trivial prompts are short; longer input (a pasted file) is never matched against the regexes. */
const MAX_TRIVIAL_PROMPT_CHARS = 240;

/**
 * True for greetings, acknowledgments, and self-contained two-operand arithmetic prompts
 * (`"hi"`, `"Turn 2: what is 51 + 29? Answer with just the number."`).
 */
export function isTrivialChatPrompt(prompt: string): boolean {
  const trimmed = prompt.trim();
  if (trimmed.length === 0 || trimmed.length > MAX_TRIVIAL_PROMPT_CHARS) return false;
  return TRIVIAL_CHAT_GREETING_RE.test(trimmed) || TRIVIAL_CHAT_ARITHMETIC_RE.test(trimmed);
}
