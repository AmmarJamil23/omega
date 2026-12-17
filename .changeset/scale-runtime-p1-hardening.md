---
"@omega/core": minor
"@omega/memory": patch
"@omega/cli": patch
---

Changed: Harden scale and runtime behavior across TrajectDB batching, memory dreaming deduplication, sandbox orphan reaping, elastic society exits, transient 429 retries, remote A2A conversation stores, large-diff TUI approvals, workflow wait-resume prompts, and the Python LangGraph starter bridge. `TraceEventKind` adds `"remote_a2a.conversation_evicted"`, and `remoteA2aAgent` adds optional `conversationStore`, `maxConversations`, and `conversationTtlMs` alongside `RemoteA2aConversationLimitError`, `RemoteA2aConversationSlot`, and `RemoteA2aConversationStore`.

<!-- api-compatible: @omega/core#TraceEventKind - the union of trace event kinds gains one member, "remote_a2a.conversation_evicted"; every caller that reads or filters a kind still type-checks and runs, and only an exhaustive switch needs the new case, as Upgrade says -->

Upgrade: Exhaustive switches on `TraceEventKind` should handle `"remote_a2a.conversation_evicted"`. Callers using `remoteA2aAgent` at high concurrency can supply a custom `conversationStore` or tune `maxConversations` / `conversationTtlMs`, and the TrajectDB sink started from `OMEGA_TRAJECTDB_URL` keeps up to `OMEGA_TRAJECTDB_MAX_TRAJECTORIES` trajectories in memory (default 512; `createTrajectDB({ maxTrajectories })` for your own instance) and waits up to `OMEGA_TRAJECTDB_EXIT_FLUSH_TIMEOUT_MS` (default 3000) for its exit flush.
