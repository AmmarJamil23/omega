---
"@omega/core": minor
"@omega/cli": patch
---

Added the `RuntimeMiddleware.editsArguments` declaration so chat can preserve approval and refusal barriers when approval is configured while allowing independent read-only calls to run concurrently when host middleware is a no-op for those calls.
