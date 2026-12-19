---
"@omega/cli": patch
---

Fixed: everyday-use problems in the `omega chat` TUI for long sessions.

- Ctrl-C now cancels a running bridged slash command. A late result no longer lands in a later session.
- The context meter resets after `/compact`, resume, rewind and a model switch, instead of staying near full.
- An `/auth` provider switch now applies to the running session.
- The status bar updates history counts incrementally instead of rescanning the whole history on every refresh.
- The turn queue is capped (100 items, 4 MiB).
- Overlays fit terminals 20 columns wide or narrower.
- Token and cost totals, and session budgets, now carry across `--continue` and `/resume`.
- A follow-up typed after Esc runs instead of returning to the draft.
- A managed cancel confirmation stays visible in the status line.
- The onboarding connector list keeps its step header in view.
- Burst typing and bracketed paste no longer leak into the login and onboarding screens.
