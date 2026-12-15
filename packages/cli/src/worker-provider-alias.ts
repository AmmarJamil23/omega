import type { ModelProvider } from "@omega/core";

function flagValue(args: readonly string[], name: string): string | undefined {
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === name) return args[i + 1];
    if (arg?.startsWith(`${name}=`)) return arg.slice(name.length + 1);
  }
  return undefined;
}

/** Wrap a provider under a second model id so a worker with `--provider <v> --model <m>` serves runs queued for `<m>`. */
export function withWorkerProviderAlias(provider: ModelProvider, aliasId: string): ModelProvider {
  return {
    id: aliasId,
    supports: provider.supports,
    generate: (request) => provider.generate(request),
    ...(provider.stream !== undefined ? { stream: (request) => provider.stream!(request) } : {}),
  };
}

/** Providers a local worker registers: its primary provider plus a `--model` alias when `--provider-id` was not explicit. */
export function workerProvidersForArgs(
  args: readonly string[],
  provider: ModelProvider,
): ModelProvider[] {
  const kind = flagValue(args, "--provider") ?? "echo";
  const explicitId = flagValue(args, "--provider-id");
  const model = flagValue(args, "--model");
  if (kind === "echo" || explicitId !== undefined || !model || model === provider.id) {
    return [provider];
  }
  return [provider, withWorkerProviderAlias(provider, model)];
}

const MISSING_PROVIDER_RE = /No provider is registered for model '([^']+)'\.[^\n]*/g;

/**
 * Rewrite the core SDK missing-provider sentence in worker output into actionable CLI advice naming
 * `--provider-id` and `--backend` without mentioning `createOmega` or `registry.register`.
 */
export function formatWorkerRunError(error: string | undefined): string | undefined {
  if (error === undefined || !error.includes("No provider is registered for model '")) return error;
  return error.replace(
    MISSING_PROVIDER_RE,
    (_match, modelId: string) =>
      `No provider is registered for model '${modelId}'. Pass --provider-id ${modelId} on omega worker, or queue the run with --backend <vendor> --model ${modelId}.`,
  );
}
