# `@future-agi/omega-agent-harness`

Governed AI agent harness profiles, composed runtime organs, and benchmark evaluation runners built on `@future-agi/omega-core`.

Requires Node.js >= 22.18.0.

## Install

```bash
npm install @future-agi/omega-agent-harness
```

## Quickstart

```ts
import { createHarnessAgent } from "@future-agi/omega-agent-harness";

const harness = createHarnessAgent({
  id: "ops-agent",
  name: "Ops Agent",
  model: process.env.OMEGA_MODEL ?? "openai:gpt-4o-mini",
  instructions: "Diagnose issues step by step and cite every command output."
});

const result = await harness.run("Summarize the workspace status.");
console.log(result.content);
```

## What is included

- **Composed harness profiles**: configurable memory, reflection, verification, budget caps, and tool governance (`defineHarness`, `createHarnessAgent`).
- **Benchmark runners (`agent-harness` bin)**: run deterministic evaluation suites and attribute failures across harness organs.
- **Workspace agent entrypoint (`@future-agi/omega-agent-harness/agent`)**: single-call workspace agent composition.

## Documentation

- [Omega documentation](https://docs.futureagi.com/docs/omega/overview)
- [SDK API reference](https://docs.futureagi.com/docs/omega/reference/sdk-api)
- [Cookbook recipe 60 (Bench your agent)](https://github.com/future-agi/omega/tree/main/examples/cookbook/60-bench-your-agent)
- [GitHub repository](https://github.com/future-agi/omega)
