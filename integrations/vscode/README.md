# Omega VS Code & Cursor Extension (`integrations/vscode`)

Sidebar Omega chat, workspace file context attachment, inline diff preview/apply, and Agent Client Protocol (ACP) stdio bridge for **VS Code** and **Cursor**.

> **Current installation status (build from source / `.vsix`):** This extension is not yet published on the VS Code Marketplace or Open VSX (`future-agi.omega-vscode`). Until marketplace publication is live, build and install it locally as a `.vsix` package from a clone of `future-agi/omega` using the steps below. (The workspace `package.json` keeps `"private": true` per `CONTRIBUTING.md` so the monorepo checkout is never accidentally published to npm.)

## Features

- **Sidebar Omega Chat (`omega.chatView`)** — Streamed responses, reasoning chunks, and session management directly in the Activity Bar.
- **Workspace File Context (`omega.attachActiveFile`)** — Attach the active file as an embedded ACP `resource` block with one click.
- **Inline Diff Preview & Apply (`omega-diff:`)** — Inspect proposed edits side-by-side via `vscode.diff`, then Apply (workspace-confined) or Reject.
- **Permission Prompts** — Interactive Approve / Always Allow / Reject cards for ACP `session/request_permission` requests.
- **Cooperative Cancellation (`omega.cancelTurn`)** — Immediately cancels active turns via ACP `session/cancel`.

## Install from Source (`.vsix`) for VS Code & Cursor

Prerequisites: Node.js `>=22.18.0`, `pnpm@10.12.1`, and the `code` (VS Code) or `cursor` (Cursor) CLI on your `PATH`.

1. **Clone and build the extension bundle** from the repository root:
   ```bash
   git clone https://github.com/future-agi/omega.git
   cd omega
   pnpm install --frozen-lockfile
   pnpm --filter @omega/agent-server build
   node integrations/vscode/scripts/build.mjs
   ```
   This builds `integrations/vscode/dist/extension.js` and bundles the ACP stdio server into `integrations/vscode/dist/omega-acp.mjs`.

2. **Package a local `.vsix` archive:**
   ```bash
   cd integrations/vscode
   pnpm run package:vsix
   ```
   This produces `integrations/vscode/omega-vscode.vsix` using `@vscode/vsce`.

3. **Install the `.vsix` into VS Code or Cursor:**
   ```bash
   # VS Code
   code --install-extension integrations/vscode/omega-vscode.vsix

   # Cursor
   cursor --install-extension integrations/vscode/omega-vscode.vsix
   ```
   Alternatively, open the Extensions view in VS Code or Cursor, choose **`...` → Install from VSIX...**, and select `integrations/vscode/omega-vscode.vsix`.

4. **Verify activation:**
   - Reload the editor window (`Developer: Reload Window`).
   - Open the **Omega** icon in the Activity Bar (or run **`Omega: Open Chat`** from the Command Palette).
   - Export a model provider key in your shell (for example `OPENAI_API_KEY` or `ANTHROPIC_API_KEY`) before launching VS Code / Cursor so the bundled ACP stdio server can connect to your provider.

## Development & Tests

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
| `omega.acp.command` | `""` (uses bundled server) | Optional executable override used to launch the Omega ACP stdio server |
| `omega.acp.args` | `[]` (uses bundled server) | Optional arguments passed to `omega.acp.command` |
| `omega.acp.mode` | `"default"` | Default ACP session mode (`default`, `auto-edit`, `plan`, `read-only`) |
