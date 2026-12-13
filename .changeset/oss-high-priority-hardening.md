---
"@omega/core": minor
"@omega/memory": minor
"@omega/cli": minor
---

Harden Linux confinement, OTLP trace export accounting, model retry jitter, memory write scaling, dream receipt encryption, MCP OAuth discovery, provider OAuth flows, and chat rewind/redo safety.

- **Linux confinement (`@omega/core`, `@omega/cli`):** Enable Linux Landlock write and network confinement alongside mount-namespace isolation, mount a private `/tmp` `tmpfs` (hiding cross-network-namespace `/tmp` sockets without walking `/tmp`), and withhold shell auto-approval when Linux confinement cannot be enforced.
- **OTLP trace export (`@omega/core`):** Raise the default OTLP egress queue to `100,000` events with evicted-trace tombstones to prevent orphan spans, and expose event- and trace-unit counters (`exportedEvents`, `tracesExported`, `tracesDropped`) on `OtelEgressStats`.
- **Model retry & jitter (`@omega/core`):** Default retry backoff and `Retry-After` handling to full jitter across `gatewayModel()`, `chatCompletionsModel()`, and runtime retries.
- **Memory write & dream receipt hardening (`@omega/core`, `@omega/memory`):** Add indexed identity lookup pushdown across SQLite, in-memory, file, and pgvector stores; derive `FileDreamReceiptStore` AES-256-GCM keys via HKDF-SHA256 from parent store keys / `OMEGA_MEMORY_FILE_KEY` and transparently migrate legacy plaintext receipt files.
- **MCP OAuth & provider auth (`@omega/cli`):** Add RFC 9728 / RFC 8414 / RFC 7591 `.well-known` OAuth discovery to `omega mcp login`, add Claude Pro/Max OAuth PKCE alongside `--device` routing and placeholder client-id validation, and complete `omega auth` / `omega login` CLI reference documentation.
- **Chat `/rewind` & `/redo` (`@omega/cli`):** Default bare `/rewind` and `/rewind --dry-run` to conversation-only, preserve user edits outside agent-managed files, warn on post-agent user edits, and wire `/redo` to `RewindCheckpointStore.redoLastRestore()`.
- **LangGraph bridge & deploy output (`@omega/cli`, Python SDK):** Mask secret-shaped tokens in both bridge stderr and error frames and print forwarded environment variable names cleanly in `omega deploy` output.

Upgrade:
- `OtelEgressStats` adds `exportedEvents`, `tracesExported`, and `tracesDropped` (all additive).
- `SandboxShellConfinementMechanism` adds `"linux-landlock"`.
- `FileDreamReceiptStore` accepts an optional second `FileDreamReceiptStoreOptions` argument and automatically migrates legacy plaintext `.dreams.json` files on read.
- Bare `/rewind [n]` (and bare `/rewind [n] --dry-run`) now default to conversation-only; pass `--files` or `--both` to restore workspace files.
