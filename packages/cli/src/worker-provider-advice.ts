import type { DurableRunWorkerResult, ModelProvider } from "@omega/core";
import { withProviderId } from "./cli-model-providers.js";

/**
 * `omega worker`'s providers. The runtime looks a claimed run's provider up by its spec's `model`, and a provider built
 * from `--provider <kind> --model <id>` keeps its own id (`openrouter:<id>`, `omega-gateway`, ...). A run queued with
 * `omega run --durable --queued --backend <vendor> --model <id>` records the bare model as its `model`, so with no
 * `--provider-id` the worker also serves its provider under the model it was given (`--model`, else `OMEGA_MODEL`) and
 * under the model its adapter names in each request, when the adapter says. Both are models this worker really sends,
 * so the alias never serves a run with another model. The echo provider answers any model and ignores `--model`, so it
 * gets no alias: a spec meant for a real model still fails instead of being answered by echo.
 */
export function workerProviders(
  args: readonly string[],
  provider: ModelProvider,
  env: Readonly<Record<string, string | undefined>> = process.env
): ModelProvider[] {
  const kind = flagValue(args, "--provider") ?? "echo";
  if (kind === "echo" || flagValue(args, "--provider-id") !== undefined) return [provider];
  const requestModel = (provider as { readonly requestModel?: unknown }).requestModel;
  const aliases = new Set(
    [flagValue(args, "--model") ?? env.OMEGA_MODEL, typeof requestModel === "string" ? requestModel : undefined]
      .map((model) => model?.trim())
      .filter((model): model is string => model !== undefined && model !== "" && model !== provider.id)
  );
  return [provider, ...[...aliases].map((model) => withProviderId(provider, model).provider)];
}

const MISSING_PROVIDER_ADVICE_RE = /(No provider is registered for model '([^'\n]*)')\. Register a provider matching the agent's model id:[^\n]*?no providers are given\./gu;

/**
 * A drained run's error as `omega worker` prints it. The core's missing-provider message ends with SDK advice
 * (`providers: [model]`, `registry.register(model)`) that a worker started from the CLI cannot follow; it is replaced
 * with the worker and queue flags that serve the model. `--model` comes first: `--provider-id` only renames the
 * worker's provider, which still sends its own model, so it is offered for a worker that already runs that model.
 * Other errors are unchanged.
 */
export function workerRunErrorText(error: string): string {
  return error.replace(
    MISSING_PROVIDER_ADVICE_RE,
    (_match, lead: string, model: string) =>
      `${lead}. Start omega worker with --provider <kind> --model ${model} (or add --provider-id ${model} when its --model already is that model), or queue the run with --backend <vendor> --model <a model this worker serves>.`
  );
}

/** The worker's result with each run's error as `workerRunErrorText` gives it, for the text and --json output. */
export function withWorkerRunAdvice(result: DurableRunWorkerResult): DurableRunWorkerResult {
  return {
    ...result,
    runs: result.runs.map((run) => (typeof run.error === "string" && run.error !== "" ? { ...run, error: workerRunErrorText(run.error) } : run))
  };
}

/** The value after `flag`, unless it is missing or is the next flag. */
function flagValue(args: readonly string[], flag: string): string | undefined {
  const index = args.indexOf(flag);
  const value = index >= 0 ? args[index + 1] : undefined;
  return value !== undefined && !value.startsWith("--") ? value : undefined;
}
