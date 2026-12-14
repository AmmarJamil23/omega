# Omega Architecture

Omega is split into a public framework repository, `omega`, and a private product
repository that builds the hosted Future AGI product. The split follows ownership and dependency direction,
not whether a module happens to be written in TypeScript or shipped in the same
user workflow.

## System Shape

```text
                            omega

  SDKs / schemas / examples / public client contracts
                         |
  CLI / TUI --- runtime --- harnesses / evals / benchmarks
                         |
      Organs / Society / self-improvement / workflows / evidence
                         |
              providers and adapters

                         ^
                         | package or declared protocol dependency only
                         |
                   private product repository

  Console / product site / desktop app
  managed server / control plane / billing / auth / org operations
  deployment / proprietary hosted implementations
```

## Public Runtime

The runtime provides portable agent execution, tools, memory, workflows,
evaluation, traces, receipts, and policy primitives. Organs (built-in capabilities
that run around the agent loop) and Society provide the public coordination model
for agent groups. Self-improvement tooling provides public primitives
for proposing, evaluating, reviewing, and recording improvements; it does not
turn an evaluation artifact into a claim that an improvement is safe or deployed.

Harnesses and benchmarks belong in `omega` so users can inspect and reproduce
their setup. Their presence is not a performance or benchmark-completion claim.
Provider packages belong here when they implement a generally usable adapter or
contract without embedding managed credentials, tenancy logic, or proprietary
hosted behavior.

The CLI and TUI are local developer tools. They may use public contracts and
configured providers, but must remain usable for supported local workflows
without a private service checkout.

## Private Product

The private product repository assembles the framework into the hosted Future AGI
product. It owns the Console, the product site, the desktop app, the managed server and control
plane, billing, authentication, organization operations, deployment, and
proprietary hosted implementations. These components may consume public runtime
packages and public client contracts, but their source and operating procedures
are not a dependency of the framework.

## Dependency Rule

The dependency graph is one way:

```text
private product --> omega
omega           -/-> private product
```

The rule applies to production dependencies, development dependencies, source
imports, generated clients, tests, examples, fixtures, build scripts, and package
metadata. The private repository consumes published versions, a pinned source revision, or a
local package-manager link of `omega`. `omega` does not use relative paths to a
sibling private checkout and does not require private test fixtures to pass.

A shared behavior belongs in `omega` only when it can be specified, tested, and
used without private product code. Otherwise it belongs in the private repository. A stable
wire contract can be public even when the service implementation is private.

## Change Boundaries

- Add public runtime behavior, portable schemas, provider adapters, examples, and
  local tooling to `omega`.
- Add hosted operations, identity, commercial flows, proprietary UX, deployment,
  and managed implementation details to the private repository.
- Put shared messages, schemas, and client interfaces in `omega`; do not copy
  private server implementation into the public repository to avoid duplication.
- Treat a cross-repository contract change as an integration change: version it,
  test both sides, document rollout and rollback, and avoid source-tree coupling.

The detailed ownership and compatibility policy is in
[docs/OPEN-CORE-BOUNDARY.md](docs/OPEN-CORE-BOUNDARY.md).

## Repository Layout

| Directory | Purpose |
| --- | --- |
| `packages/` | All 33 TypeScript workspace packages (runtime, memory, CLI, Studio, harnesses, providers, adapters) |
| `sdks/` | Non-Node SDKs (including the zero-dependency Python client `sdks/python/omega_client`) |
| `integrations/` | Editor and protocol integrations (`integrations/vscode` extension and `integrations/acp` stdio server) |
| `hub/` | Community and maintainer Omega Hub entries (`omega-hub/v1`), manifests, and recorded demos |
| `examples/` | Runnable examples: `examples/cookbook/` (keyless recipes), `examples/docs/` (doc snippets), `examples/demos/` (self-improvement & memory journeys), `examples/journeys/`, `examples/omega-agents/` |
| `docs/` | Public documentation (`docs/public-docs/`), architecture/boundary references, memory docs, and maintainer policies |
| `bench/` | Benchmark acquisition, staging, evaluation wrapper (`bench/bench.py`), and harnesses (`bench/harnesses/`) |
| `docker/` | Dockerfiles and runtime container assets (`docker-compose.yml` at repo root) |
| `packaging/` | Packaging recipes (Homebrew formula templates, standalone bundle installers) |
| `release/` | Public distribution manifest (`release/distribution.json`), export stability ledger (`release/export-stability.json`), and version policy (`release/version-policy.json`) |
| `api-reports/` | Committed API Extractor `.api.md` reports for every published entry point (verified by `pnpm check:api-reports`) |
| `schemas/` | Public JSON Schemas for agent specs, bundles, protocols, and manifests |
| `scripts/` | Build, verification, docs, release, CI workflow-policy, and hygiene automation |
| `skills/` | Reusable Agent Skills (`SKILL.md` packs for Omega core and framework migrations) |
| `rsi/` | Recursive self-improvement runtime components and tests |
| `experiments/` | Exploratory scripts and non-production prototypes |
| `fixtures/` | Shared recorded fixtures used across keyless tests |
| `tools/` | Auxiliary tooling lockfiles (including `tools/api-extractor` for API report generation) |

## Workspace Package Map (`packages/*`)

All 33 workspace packages under `packages/`, grouped by architectural layer:

### Core Runtime, Memory & Public SDK

| Directory | Package | Responsibility | Workspace deps |
| --- | --- | --- | --- |
| `packages/memory` | `@omega/memory` | Standalone governed memory engine: stores, event log, write guards, recall/ranking, temporal envelopes, ingest pipelines, ontology/graph recall, dreaming, external backend drivers, conformance kit | *(none)* |
| `packages/core` | `@omega/core` | Core runtime: agent loop, model providers, tools, MCP, durable workflows, organs, societies, evals, guardrails, tracing, self-improvement primitives | `@omega/memory` |
| `packages/sdk` | `@omega/sdk` | Stable public SDK facade re-exporting the curated `@omega/core` API | `@omega/core`, `@omega/studio-protocol` |
| `packages/bridge-runtime-node` | `@omega/bridge-runtime-node` | Trusted Node adapters and explicit callables over `omega-bridge/1` | *(none)* |
| `packages/managed-client` | `@omega/managed-client` | Typed HTTP client for hosted Omega servers (unpublished workspace helper) | *(none)* |

### CLI, TUI, Local Server & Studio

| Directory | Package | Responsibility | Workspace deps |
| --- | --- | --- | --- |
| `packages/cli` | `@omega/cli` | `omega` CLI & interactive TrueColor TUI (`omega chat`, `omega run`, `omega serve`, `omega dev`, `omega deploy`, `omega hub`, `omega init`, `omega doctor`) | `@omega/agent-harness`, `@omega/agent-server`, `@omega/bench`, `@omega/browser-tools-provider`, `@omega/code-worker-adapter`, `@omega/core`, `@omega/gateway`, `@omega/hub`, `@omega/managed-client`, `@omega/memory`, `@omega/model-provider-adapter`, `@omega/sandbox-hosted-provider`, `@omega/studio` |
| `packages/agent-server` | `@omega/agent-server` | Production HTTP agent server (`omega serve`), project bundle loading, local Docker & control-plane deploy (`omega deploy`) | `@omega/core`, `@omega/gateway`, `@omega/studio`, `@omega/studio-adapter-bridge`, `@omega/studio-protocol` |
| `packages/studio-protocol` | `@omega/studio-protocol` | Versioned local Studio DTOs, event contracts, and validation | `@omega/core` |
| `packages/studio` | `@omega/studio` | Local-first headless Studio workflow graph and run server | `@omega/core`, `@omega/studio-adapter-bridge`, `@omega/studio-adapter-omega-agents`, `@omega/studio-protocol`, `@omega/studio-ui` |
| `packages/studio-ui` | `@omega/studio-ui` | Local Studio React canvas bundled into static assets served by `omega dev` / `omega serve` | *(none)* |
| `packages/studio-adapter-bridge` | `@omega/studio-adapter-bridge` | Studio entries for external-process agents speaking `omega-bridge/1` (including Python ASGI) | `@omega/core`, `@omega/studio-protocol` |
| `packages/studio-adapter-omega-agents` | `@omega/studio-adapter-omega-agents` | Public-handle adapter connecting Omega Agents to local Studio | `@omega/agent-harness`, `@omega/core`, `@omega/studio-protocol` |
| `packages/gateway` | `@omega/gateway` | Messaging gateway adapters (Telegram, Slack, WhatsApp, signed echo), webhook registry, and pairing | *(none)* |

### Harnesses, Benchmarks & Hub

| Directory | Package | Responsibility | Workspace deps |
| --- | --- | --- | --- |
| `packages/agent-harness` | `@omega/agent-harness` | Configurable agent profiles (`defineHarness`, `createHarnessAgent`) and benchmark runners | `@omega/bench`, `@omega/browser-tools-provider`, `@omega/core` |
| `packages/bench` | `@omega/bench` | Benchmark harnesses and keyless memory evaluation runners | `@omega/core` |
| `packages/hub` | `@omega/hub` | Zero-dependency ESM validator, catalog builder, schema, and asciicast helpers for `omega-hub/v1` | *(none)* |

### Model, Workflow & Ecosystem Adapters

| Directory | Package | Responsibility | Workspace deps |
| --- | --- | --- | --- |
| `packages/model-provider-adapter` | `@omega/model-provider-adapter` | Provider-neutral model adapter helpers and conformance kit | `@omega/core` |
| `packages/model-chat-provider` | `@omega/model-chat-provider` | Concrete chat-style model provider adapter | `@omega/core`, `@omega/model-provider-adapter` |
| `packages/model-response-provider` | `@omega/model-response-provider` | Concrete structured-response model provider adapter | `@omega/core`, `@omega/model-provider-adapter` |
| `packages/workflow-runtime-adapter` | `@omega/workflow-runtime-adapter` | Provider-neutral workflow runtime adapter helpers | `@omega/core` |
| `packages/workflow-local-provider` | `@omega/workflow-local-provider` | Local workflow runtime provider adapter | `@omega/core`, `@omega/workflow-runtime-adapter` |
| `packages/workflow-graph-provider` | `@omega/workflow-graph-provider` | Graph workflow runtime provider adapter for `AgentWorkflow` | `@omega/core`, `@omega/workflow-local-provider`, `@omega/workflow-runtime-adapter` |
| `packages/code-worker-adapter` | `@omega/code-worker-adapter` | Product-neutral code-worker adapter helpers and admission kit | `@omega/core` |
| `packages/langchain-adapter` | `@omega/langchain-adapter` | Expose LangChain tools as Omega tools with an optional peer | `@omega/core`, `@omega/memory` |

### Browser, Sandbox, Realtime & Robotics Providers

| Directory | Package | Responsibility | Workspace deps |
| --- | --- | --- | --- |
| `packages/browser-tools-provider` | `@omega/browser-tools-provider` | Playwright-backed browser tool provider | `@omega/core` |
| `packages/computer-use-provider` | `@omega/computer-use-provider` | Sandboxed Linux desktop computer-use provider in Docker | `@omega/core` |
| `packages/sandbox-hosted-provider` | `@omega/sandbox-hosted-provider` | Hosted sandbox providers (Daytona, E2B) over REST | `@omega/core` |
| `packages/realtime-adapter` | `@omega/realtime-adapter` | Vendor-neutral realtime adapter helpers | `@omega/core` |
| `packages/realtime-room-provider` | `@omega/realtime-room-provider` | Room-style realtime provider adapter | `@omega/core`, `@omega/realtime-adapter` |
| `packages/realtime-telephony-provider` | `@omega/realtime-telephony-provider` | Telephony realtime provider adapter | `@omega/core`, `@omega/realtime-adapter`, `@omega/realtime-room-provider` |
| `packages/realtime-web-provider` | `@omega/realtime-web-provider` | Browser/WebRTC realtime provider adapter | `@omega/core`, `@omega/realtime-adapter`, `@omega/realtime-room-provider` |
| `packages/robotics-adapter` | `@omega/robotics-adapter` | Vendor-neutral robotics transport adapter helpers | `@omega/core` |
| `packages/robotics-ros2-provider` | `@omega/robotics-ros2-provider` | ROS2 robotics provider adapter | `@omega/core`, `@omega/robotics-adapter` |

## Where to Start for Common Changes

| Goal | Start here | Narrow verification |
| --- | --- | --- |
| Change runtime loop, models, tools, workflows, or evals | `packages/core/src/` | `pnpm --filter @omega/core test` |
| Add or fix a memory backend or recall rule | `packages/memory/src/` | `pnpm --filter @omega/memory test` |
| Add or update a CLI command or TUI feature | `packages/cli/src/` | `pnpm --filter @omega/cli test` |
| Change `omega serve` / `omega deploy` HTTP server | `packages/agent-server/src/` & `packages/studio/src/` | `pnpm --filter @omega/agent-server test` |
| Update local Studio UI | `packages/studio-ui/src/` | `pnpm --filter @omega/studio-ui test` |
| Add a cookbook recipe or public doc | `examples/cookbook/` & `docs/public-docs/` | `pnpm docs:check` |
| Add an Omega Hub entry | `hub/<id>/` | `omega hub check <id> --record` |
