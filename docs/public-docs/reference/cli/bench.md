# omega bench
<!-- page: type=reference status=ready applies-to=cli -->

inspect <taskDir> Read task.yaml and show the benchmark run plan.

## Usage

<!-- verified-by: packages/cli/src/cli-help-and-polish.test.ts -->
```text
omega bench inspect <taskDir> [--json]
omega bench plan <taskDir> [--json]
omega bench official-plan --runner harbor --runner-launcher uvx --agent omega-terminal-agent --model omega-frontier-latest --dataset terminal-bench@2.0 --n-attempts 5 [--n-concurrent 8] [--out manifest.json]
omega bench official-campaign plan --stage 1|10|100|1000|10000 --campaign-id ID --manifest manifest.json --parity-proof parity.json --concurrency N --out plan.json [--previous-receipt receipt.json]
omega bench official-campaign run --plan plan.json --parity-proof parity.json [--previous-receipt receipt.json] [--execute --state state.json --receipt-out receipt.json --resume-dead-owner --omega-codex-oauth]
omega bench official-campaign unlock --state state.json --force
omega bench tui-corpus run --corpus corpus-10k.json --db .omega/tui-corpus.sqlite [--max-tasks N] -- EXTERNAL_WORKER [ARG...]
omega bench official-run --manifest manifest.json [--dry-run] [--runner-env-file .env] [--import --run-dir runs/<runId> --evidence-out evidence.json --feedback-out failure-feedback.json] [--receipt-out receipt.json]
omega bench official-resume jobs/<jobName> --manifest manifest.json --receipt-out receipt.json [--previous-receipt prior-receipt.json] [--runner-env-file .env] [--evidence-out evidence.json] [--feedback-out failure-feedback.json]
omega bench official-import runs/<runId> [--manifest manifest.json] [--out evidence.json] [--feedback-out failure-feedback.json] [--json]
omega bench official-gate evidence.json [--preset public-subset|release-candidate|leaderboard-top5|leaderboard-strict] [--out eval-result.json] [--json]
omega bench bridge-verify <code-worker-run.json> [--bridge-result result.json] [--code-worker-run run.json] [--check] [--json]
omega bench harbor-repair-proof evidence.json [--task-id task] [--repair-store repairs.json --repair-run-id run] [--out proof.json] [--check] [--no-require-safe-repair-runtime] [--json]
omega bench self-improvement-import <runDir> [--task-dir path] [--task-id id] [--metric-direction metric:higher|lower] [--out evidence.json] [--json]
omega bench self-improvement-gate evidence.json [--metric metricName] [--min-score n] [--max-score n] [--require-private-boundary] [--require-no-leak] [--out gate.json] [--json]
omega bench sia-plan --task gpqa|--task-dir ./task [--max-generations 5] [--run-id 1] [--backend claude|openhands] [--out manifest.json] [--json]
omega bench sia-inspect <taskDir> [--task-id id] [--shared-dir path] [--out inspection.json] [--json]
omega bench sia-import <runDir> [--task-inspection inspection.json] [--manifest manifest.json] [--primary-metric accuracy] [--out evidence.json] [--json]
omega bench sia-gate evidence.json [--primary-metric accuracy] [--min-primary-metric n] [--require-improvement] [--out eval-result.json] [--json]
omega bench tau-plan --agent-llm model --user-llm model [--domain retail --domain airline --domain telecom] [--num-trials 4] [--save-to-prefix omega-tau] [--out manifest.json] [--json]
omega bench tau-import <resultsDir|results.json|submission.json...> [--manifest manifest.json] [--dataset-version version] [--out evidence.json] [--json]
omega bench tau-gate evidence.json [--min-pass-at-k 4:0.5] [--require-core-domains] [--require-dataset-pinned] [--out eval-result.json] [--json]
omega bench submission-package --evidence evidence.json --manifest manifest.json --agent-url https://example.com/omega-terminal-agent --agent-name "Omega Terminal Agent" --agent-org "Future AGI" --model-name futureagi/omega-terminal [--out submission-package.json] [--materialize --destination-root ./leaderboard-submission --materialization-out materialization.json] [--json]
omega bench submission-transport --package submission-package.json --materialization materialization.json [--repo-path ./terminal-bench-2-leaderboard] [--json]
```

## Common options

- `--help`, `-h`: print the full command help and exit `0`.
- `--json`: emit machine-readable JSON output where supported by the subcommand.

## Exit codes

- `0`: command succeeded.
- `1`: command ran and reported an operational failure or refusal.
- `2`: invalid arguments, unknown flag, or missing required configuration.

See [Exit codes](../exit-codes.md) for the complete CLI exit-code contract.

## Related

- [CLI command reference](index.md): browse all `omega` command families.
- [Full CLI reference](../cli.md): complete flag listing across the CLI.
