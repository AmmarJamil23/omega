---
"@omega/core": minor
"@omega/memory": minor
"@omega/cli": minor
---

Added: Linux Landlock kernel shell write confinement (`linux-landlock`; network `none`/`egress` still need a network namespace and are refused without one) in `@omega/core`, enterprise managed settings (`managed-settings.json`) and reusable named permission profiles (`--permission-profile`, `/permission-profile`) in `@omega/cli`, opt-in anonymous PostHog product analytics and scrubbed crash reporting (`omega telemetry status|on|off`, off unless you run `omega telemetry on`) in `@omega/cli`, and dry-run write-plan parity (`plannedWrites`) in `@omega/memory` and `/evolve` / `omega evolve`.

Fixed: causal attribution scoring for RRF-fused memory traces (`additiveScore` instead of raw RRF rank score), cross-session `/dream` contradiction quarantine preserving unrelated facts, strict unknown-flag validation and bitemporal `--as-of` filtering across all `omega memory` verbs, and remaining prototype-read hygiene and docs-example regressions.

Upgrade: `@omega/core` adds `"linux-landlock"` to `SandboxShellConfinementMechanism` and `SandboxNetworkMechanism`; `@omega/memory` adds `LivingReconciliationPlannedWrite` and optional `plannedWrites` on `LivingReconciliationResult`. The CLI/TUI can now send anonymous usage and scrubbed crash telemetry, but only after you opt in with `omega telemetry on` (or `OMEGA_TELEMETRY=1`); it stays off by default, and always off in CI/tests. Turn it off any time via `omega telemetry off`, `OMEGA_TELEMETRY=0`, `DO_NOT_TRACK=1`, or `"telemetry": false` in config.
