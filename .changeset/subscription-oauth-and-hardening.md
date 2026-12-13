---
"@omega/core": minor
"@omega/memory": minor
"@omega/cli": minor
---

Added: Claude Pro / Max (Anthropic) subscription OAuth support alongside ChatGPT, GitHub Copilot, Google Gemini, xAI, and OpenRouter; track unpriced paid spend calls separately from free models in token-only budgets; flag partial pricing in model-judge suite totals; add DataStax Astra secureConnectBundle mTLS metadata and SNI host-ID routing; and harden LangGraph error masking, shell confinement auto-approval gating, and /redo rewind restoration.

Upgrade: All new fields (`OmegaSpend.unpricedCalls`, `OmegaSpendReservation.unpriced`, `OmegaSpendAttemptSettlement.unpriced`, `CassandraClientOptions.secureConnectBundle`, `ResolvedMemoryTls.verifyHostname`) are optional and backward-compatible. No action is required for existing callers.
