---
"@omega/core": minor
---

Changed: add the "protocol_marker" ReAct parse error and reject leaked tool-call envelopes while preserving literal chat-template and tool-protocol markers in tool data.

Upgrade: callers that exhaustively handle `ReActParseErrorCode` must add a `protocol_marker` case. This code is raised when an Action Input starts with a leaked chat-template or tool-protocol envelope; literal markers embedded in user data remain valid.
