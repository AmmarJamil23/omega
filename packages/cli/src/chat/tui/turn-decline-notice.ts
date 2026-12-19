import type { ModelDecline } from "@omega/core";

/**
 * The one-line notice for a turn the provider declined (`RunOutput.decline`), or undefined for an
 * ordinary answer. Presentation only: history keeps the reply as the provider sent it.
 */
export function turnDeclineNotice(
  decline: ModelDecline | undefined,
  answerShown: boolean,
): string | undefined {
  if (decline === undefined) return undefined;
  if (decline.kind === "classifier_refusal")
    return "The provider's safety check stopped this reply.";
  return answerShown
    ? "The provider's content filter cut this reply short. It may be incomplete."
    : "The provider's content filter blocked this reply.";
}
