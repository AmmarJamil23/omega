# `@future-agi/omega-sdk`

The curated stable TypeScript SDK for building governed Omega agents, workflows, and remote deployments.

Requires Node.js >= 22.18.0.

## Install

```bash
npm install @future-agi/omega-sdk
```

The hosted-server requirement for managed-agent specs, under "What is in it", still applies.

## Quickstart

```ts
import { agent, createOmega, createProviderFromModel } from "@future-agi/omega-sdk";

const model = process.env.OMEGA_MODEL ?? "openai:gpt-4o-mini";
const app = createOmega({
  providers: [createProviderFromModel(model)],
  agents: [agent({ id: "helper", name: "Helper", instructions: "Answer concisely.", model })]
});

const run = await app.run("helper", "Give me two tips for reliable retries.");
console.log(run.content);
```

## What is in it

- **Core agent & workflow builders**: `agent`, `tool`, `createOmega`, `runAgent`, `defineWorkflow`, `defineCrew`, `createProviderFromModel`, and durable stores re-exported from `@future-agi/omega-core`.
- **Managed specs (`toManagedAgentSpec`)**: `toManagedAgentSpec`: compiles a local agent spec for a managed deployment (needs a hosted Omega server to execute remotely).
- **Subpaths**:
  - `@future-agi/omega-sdk/react` — `useStream` React hook for streaming runs from `omega serve`.
  - `@future-agi/omega-sdk/langgraph` — drop-in client surface for `@langchain/langgraph-sdk` codebases.

## Documentation

- [Omega documentation](https://docs.futureagi.com/docs/omega/overview)
- [SDK API reference](https://docs.futureagi.com/docs/omega/reference/sdk-api)
- [Connect to a deployment](https://docs.futureagi.com/docs/omega/deploy/connect-to-a-deployment)
- [GitHub repository](https://github.com/future-agi/omega)
