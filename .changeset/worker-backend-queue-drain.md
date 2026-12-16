---
"@omega/cli": patch
---

Fixed: `omega worker --provider <kind> --model <id>` now drains a run queued with `omega run --durable --queued --backend <vendor> --model <id>` without `--provider-id`: with no `--provider-id`, the worker also serves its provider under the model it runs (`--model`, else `OMEGA_MODEL`, and the model its adapter sends). Not for echo. A drained run that no provider serves now prints the worker and queue flags that serve its model (`--model`, `--provider-id` when the worker already runs that model, `--backend`) instead of SDK advice (`providers: [model]`, `registry.register(model)`), in the text and `--json` output of local and `--server` workers.
