# Omega VS Code & Cursor Extension (`integrations/vscode`)

Native sidebar chat, workspace file context attachment, inline diff preview/apply, and Agent Client Protocol (ACP) stdio bridge for **VS Code** and **Cursor**.

## Features

- **Sidebar Omega Chat (`omega.chatView`)** — Streamed responses, reasoning chunks, and session management directly in the Activity Bar.
- **Workspace File Context (`omega.attachActiveFile`)** — Attach the active file as an embedded ACP `resource` block with one click.
- **Inline Diff Preview & Apply (`omega-diff:`)** — Inspect proposed edits side-by-side via `vscode.diff`, then Apply (workspace-confined) or Reject.
- **Permission Prompts** — Interactive Approve / Always Allow / Reject cards for ACP `session/request_permission` requests.
- **Cooperative Cancellation (`omega.cancelTurn`)** — Immediately cancels active turns via ACP `session/cancel`.

## Install

Install **Omega Agent** from the [VS Code Marketplace](https://marketplace.visualstudio.com/items?itemName=future-agi.omega-vscode) or [Open VSX](https://open-vsx.org/extension/future-agi/omega-vscode). Each Omega release also attaches `omega-vscode-<version>.vsix` for pinned or offline installs; use `code --install-extension omega-vscode-<version>.vsix` (or `cursor --install-extension ...`). Full steps: [Install the VS Code and Cursor extension](../../docs/public-docs/get-started/editor-extension.md).

## Build & Test

From the repository root:

```bash
pnpm --filter @omega/agent-server build
node integrations/vscode/scripts/build.mjs
pnpm exec tsc -p integrations/vscode/tsconfig.json --noEmit
pnpm exec vitest run integrations/vscode/src/extension.test.ts
```

## Configuration

| Setting | Default | Description |
| --- | --- | --- |
| `omega.acp.command` | empty | Executable override used to spawn the Omega ACP stdio server; empty uses the bundled server |
| `omega.acp.args` | `[]` | Arguments for `omega.acp.command`; empty uses the bundled server |
| `omega.acp.mode` | `"default"` | Default ACP session mode (`default`, `auto-edit`, `plan`, `read-only`) |
