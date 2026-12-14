---
"@omega/core": major
"@omega/memory": patch
"@omega/cli": patch
---

Breaking: Harden scale and runtime behavior across TrajectDB batching, memory dreaming deduplication, sandbox orphan reaping, elastic society exits, transient 429 retries, remote A2A conversation stores, large-diff TUI approvals, workflow wait-resume prompts, and the Python LangGraph starter bridge. `TraceEventKind` adds `"remote_a2a.conversation_evicted"`, and `remoteA2aAgent` adds optional `conversationStore`, `maxConversations`, and `conversationTtlMs` alongside `RemoteA2aConversationLimitError`, `RemoteA2aConversationSlot`, and `RemoteA2aConversationStore`.

Upgrade: Exhaustive switches on `TraceEventKind` should handle `"remote_a2a.conversation_evicted"`. Callers using `remoteA2aAgent` at high concurrency can supply a custom `conversationStore` or tune `maxConversations` / `conversationTtlMs`, and the TrajectDB sink started from `OMEGA_TRAJECTDB_URL` keeps up to `OMEGA_TRAJECTDB_MAX_TRAJECTORIES` trajectories in memory (default 512; `createTrajectDB({ maxTrajectories })` for your own instance) and waits up to `OMEGA_TRAJECTDB_EXIT_FLUSH_TIMEOUT_MS` (default 3000) for its exit flush.
