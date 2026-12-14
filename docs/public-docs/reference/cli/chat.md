# omega chat
<!-- page: type=reference status=ready applies-to=cli -->

[--workspace <dir>] [--project <id>] [--memory-store <path>] [--session-store <path>]

## Usage

<!-- verified-by: packages/cli/src/cli-help-and-polish.test.ts -->
```text
omega chat [--backend <vendor>] [--model <id>]  start the terminal chat experience
omega chat
omega chat [--backend <backend>] [--model <model>] [--session <id>] [--context-store .omega/contexts.json] [--context-repair-policy-record-store .omega/context-repair-policy-records.json|--no-context-repair-policy] [--json]
```

## Common options

- `--help`, `-h`: print the full command help and exit `0`.
- `--json`: emit machine-readable JSON output where supported by the subcommand.

## Exit codes

- `0`: command succeeded.
- `1`: command ran and reported an operational failure or refusal.
- `2`: invalid arguments, unknown flag, or missing required configuration.

See [Exit codes](../exit-codes.md) for the complete CLI exit-code contract.

## Privacy and local probes

When TrajectDB autodetect is enabled, `omega chat` probes loopback `http://127.0.0.1:8090` once to detect a local TrajectDB instance. Set `OMEGA_TRAJECTDB_AUTODETECT=0` or `OMEGA_OFFLINE=1` to disable local TrajectDB probing.

## Related

- [CLI command reference](index.md): browse all `omega` command families.
- [Full CLI reference](../cli.md): complete flag listing across the CLI.
