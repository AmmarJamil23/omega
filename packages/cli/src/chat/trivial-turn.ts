/**
 * Shared classification for self-contained trivial/conversational chat turns.
 *
 * Used across `trajectdb-bridge.ts` (skipping trajectory recall), `live-controller.ts`
 * (skipping trivial raw-turn FileMemoryStore churn and redundant pre-turn searches), and
 * `deferred-tools-provider.ts` (keeping trivial turns on a minimal token budget with only
 * `tool_search` mounted instead of sending ~12-15k chars of coding/web schemas and heavy
 * verification rubrics).
 */

export const TRIVIAL_CHAT_GREETING_RE =
  /^(?:hi|hello|hey|yo|ping|pong|thanks|thank\s+you|ok|okay|yes|no|sure|cool|great|bye|exit|quit)[!.?]*$/iu;

export const TRIVIAL_CHAT_ARITHMETIC_RE =
  /^(?:turn\s+\d+\s*:\s*)?(?:what(?:'s|\s+is)|calculate|compute|solve)\s+\d+(?:\.\d+)?\s*[+\-*/x×÷]\s*\d+(?:\.\d+)?(?:\s*[?.,!]+)?(?:\s+answer\s+with\s+(?:just|only)\s+the\s+number\.?)?$/iu;

/** Trivial prompts are short; longer input (a pasted file) is never matched against the regexes. */
const MAX_TRIVIAL_PROMPT_CHARS = 240;

const NON_TRIVIAL_TOOL_OR_DOMAIN_HINT_RE =
  /(?:[`$|;&\\]|\/[a-zA-Z0-9._-]+|https?:\/\/|www\.|\.[a-z0-9]{1,8}\b|\b(?:file|files|dir|directory|folder|path|repo|repository|git|github|branch|commit|diff|code|bug|fix|patch|edit|write|read|create|delete|move|rename|search|grep|find|list|shell|bash|terminal|cmd|command|script|test|tests|spec|lint|build|run|exec|compile|install|deploy|serve|worker|browser|open|visit|click|page|site|website|web|fetch|download|upload|pdf|csv|json|yaml|toml|xml|sql|excel|spreadsheet|workbook|memory|remember|recall|forget|earlier|previous|last\s+time|conversation|name|manager|prefer|approval|sandbox|posture|session|status|tool|tools|agent|agents|subagent|subagents|task|tasks|society|schedule|cron|background|provider|providers|rebind|mcp|skill|skills|hook|hooks|doctor|config|setup|login|logout|auth|theme|model|models|plan|compact|undo|redo|rewind|history|why|share|copy|inspect|verify|diagnose|debug|trace|use)\b)/iu;

/**
 * True for greetings, acknowledgments, and self-contained two-operand arithmetic prompts
 * (`"hi"`, `"Turn 2: what is 51 + 29? Answer with just the number."`).
 */
export function isTrivialChatPrompt(prompt: string): boolean {
  const trimmed = prompt.trim();
  if (trimmed.length === 0 || trimmed.length > MAX_TRIVIAL_PROMPT_CHARS) return false;
  return TRIVIAL_CHAT_GREETING_RE.test(trimmed) || TRIVIAL_CHAT_ARITHMETIC_RE.test(trimmed);
}

/**
 * True when an interactive chat user message is a short, self-contained conversational or factual
 * prompt with no file, shell, web, memory, status, provider, or tool intent. A keyword denylist:
 * it misses workspace requests worded without a listed word ("Summarize the README"), so the
 * tool surface gates on {@link isTrivialChatPrompt} instead.
 */
export function isConversationalNoToolTurn(prompt: string): boolean {
  const trimmed = prompt.trim();
  if (trimmed.length === 0 || trimmed.length > 240) return false;
  if (isTrivialChatPrompt(trimmed)) return true;
  if (
    trimmed.includes("\n") ||
    trimmed.includes("{") ||
    trimmed.includes("}") ||
    trimmed.includes("=>")
  ) {
    return false;
  }
  return !NON_TRIVIAL_TOOL_OR_DOMAIN_HINT_RE.test(trimmed);
}
