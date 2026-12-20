---
"@omega/core": minor
"@omega/cli": minor
---

Added: `RuntimeMiddleware.editsArguments` lets middleware declare that it leaves a tool call's arguments alone, so independent read-only calls can run concurrently when approval is configured. Chat uses it to restore four-way read-only tool fan-out.

- `omega account org members` lists, invites, re-roles and removes organization members through the governance routes, without printing session or invite tokens.
- `omega project export <archive>` and `omega project import <archive>` move chat sessions, background task records and safe chat settings between workspaces. Credentials, connectors, skills and memory stay behind.
- `/doctor perf` shows local, opt-in turn timing receipts with a session median, p95 and a prior-session baseline.
- `omega chat --backend bedrock` routes to the Bedrock provider instead of refusing it as an unknown custom provider.
- `--text-tool-calling` lets text-only local or custom models run tools from ReAct-style text; routes known to lack native tool calling use it automatically.
- `omega agent-mailbox open --peer-edge sender->recipient` enforces caller-authenticated, directed peer edges for policy-protected mailbox sessions.
- Background shell jobs belong to the chat session, survive the turn that started them, and show in `/ps`, the process panel and the background tray.
- The TUI and line mode enforce managed model allow and deny rules on picker, `/model`, auto-model and failover switches, and fail closed when managed settings cannot be read.
- Managed `tools.allow` rules now pre-approve matching low-risk chat calls; ask, deny, plan mode, sandbox refusals and high-risk calls still stop for approval.
- Destructive local Git commands (`reset --hard`, `clean -f`, `checkout -f`, `branch -D`, `stash drop`, `switch --discard-changes` and similar, in any flag order) always ask for approval.
- Every model-bound tool result is screened for injected instructions, not only web and MCP results.
- Chat memory refuses instruction-shaped writes, and `omega memory put --no-write-gate` warns that it bypasses the gate.
- The fast verifier no longer runs workspace `package.json` scripts on its own; deep acceptance commands are killed with their whole process group on timeout.
- Stopping a shell turn also stops descendants that left the process group with `setsid`.
- `/rewind --files` and `--both` no longer restore paths changed by unknown shell or MCP mutations unless you pass `--include-unscoped`.
- One text-only stream cut after visible output is retried once, with the draft replaced in place.
- A component render crash reloads the TUI presentation once instead of exiting.
- Certificate-verification failures stop retrying and show a card naming the system trust store and `NODE_EXTRA_CA_CERTS`.
- Large structured tool results are previewed with a bounded writer.
- Remote approvals and tool cards name the remote workspace that runs the action.
- Resumed or imported transcripts have orphan tool calls and results repaired on the model request.
- The launcher enables Node's environment proxy support when `HTTP(S)_PROXY` is set on Node 22.21+ and 24+.
- Background bundle updates wait for running sessions of the same install to finish.
- Chat starts MCP servers concurrently with a five-second per-server startup budget.
- Self-hosted gateway sessions evict idle chat runners after an idle timeout and above a resident cap.
- Failed handoffs that are known not to have started are retried with a bounded backoff; `/offload` shows retrying and unknown states.
- Line-mode, one-shot and headless chat send completion and failure notifications.
- Settled managed conversations are restored after a restart.
- Ctrl-V and `/paste` read the clipboard on native Windows.
- `omega personal` help says personal hosting is hosted-only and points to `omega gateway`.

Upgrade: code that switches over `AgentMailboxGuardCode` handles three new codes, `agent_mailbox_peer_not_allowed`, `agent_mailbox_caller_required` and `agent_mailbox_caller_mismatch`, which a policy-protected session raises for an unlisted peer edge or a missing or mismatched caller.

<!-- api-compatible: @omega/core#RunShellJobs.persistent - a RunShellJobs comes from createRunShellJobs, which sets the new field; no API took a caller-built table before this change, so every existing caller still type-checks -->
<!-- api-compatible: @omega/core#RunShellJobs.poll - a RunShellJobs comes from createRunShellJobs, which implements the new method; no API took a caller-built table before this change, so every existing caller still type-checks -->
<!-- api-compatible: @omega/core#RunShellJobs.stop - a RunShellJobs comes from createRunShellJobs, which implements the new method; no API took a caller-built table before this change, so every existing caller still type-checks -->
