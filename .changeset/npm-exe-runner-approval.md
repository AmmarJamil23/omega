---
"@omega/core": patch
"@omega/cli": patch
---

Fixed: `npm exe <pkg>` now asks for approval like `npm exec <pkg>`. npm expands a unique command prefix, so `exe` runs `exec` and fetches and runs a remote package, but the command risk classifier rated `npm exe canary-pkg-x` and `npm --yes exe canary-pkg-x` low and chat auto-ran them in a trusted directory. The classifier now rates them high risk (`remote_code_execution`), and the chat safety net picks them as package runner candidates. `ex` stays unflagged because npm refuses it as ambiguous (`explain`, `explore`).
