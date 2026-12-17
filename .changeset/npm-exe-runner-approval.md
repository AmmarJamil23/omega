---
"@omega/core": patch
"@omega/cli": patch
---

Fixed: `npm exe <pkg>` and package initializers now ask for approval like `npm exec <pkg>`. npm runs a unique command prefix as that command, so `exe` runs `exec`, and `npm init <pkg>` runs `npm exec create-<pkg>`; `pnpm create <pkg>`, `yarn create <pkg>` and `bun create <pkg>` also fetch and run a remote package. The command risk classifier rated these low and chat auto-ran them in a trusted directory. It now rates them high risk (`remote_code_execution`): `npm exe`, `npm init`/`create` given a package operand (with npm's aliases and unique prefixes of both, such as `innit` and `cr`), and `pnpm`/`yarn`/`bun create` (and `bun c`) given one. A bare `npm init`, `npm init -y` or `npm create --yes` only writes a local package.json and stays low. The chat safety net picks the same shapes as candidates. `ex` stays unflagged because npm refuses it as ambiguous (`explain`, `explore`).
