# Docker image check and contents
<!-- page: type=reference status=ready applies-to=cli -->

## Check that it works

The container runs `node -- /app/omega-launch.cjs help` from `/app`: its entrypoint, then its default command. The check reads both from the Dockerfile, runs that command against a built checkout and prints what `docker run --rm omega-cli` prints on stdout:

<!-- verified-by: examples/docs/deploy/docker/container-command.test.ts -->
```bash
node --import tsx examples/docs/deploy/docker/container-command.ts
```

<!-- output-of: node --import tsx examples/docs/deploy/docker/container-command.ts -->
```text
$ node -- /app/omega-launch.cjs help
omega — terminal-first agent framework

Getting started:
  omega setup                            connect a model (guided first-run)
  omega chat                             start the terminal chat experience
  omega login <vendor> --api-key         store a model API key (or pass --key <v>)
  omega auth status                      show configured credentials (no secrets)
  omega doctor                           diagnose your environment

Build & run agents:
  omega init [dir]                       scaffold an agent project (spec, workflow, eval)
  omega export --definition <omega-agent.json> --out <dir> [--json]  export an archive as a runnable project
  omega run --spec <file> --input "..."  run an agent spec
  omega validate --spec <file>           validate an agent spec
  omega dev [--project <dir>]            open local Studio for a project
  omega agents run "<task>" --model <spec> --workspace <dir>
                                         run Omega Agents with explicit model/workspace
  omega subagent run --command <cli> --task "..."
                                         run one command-line subagent (omega subagent list finds past runs)
  omega serve --token-file <path>        serve a Studio project in production
  omega deploy --local-docker            deploy a Studio project (or --control-plane <url> or --region <name>)

More:
  omega <command> --help                 options for a single command
  omega help --all                       every public command, grouped

Docs: https://docs.futureagi.com/docs/omega · https://docs.futureagi.com/docs/omega/get-started/quickstart · https://docs.futureagi.com/docs/omega/reference/sdk-api
```

Nothing goes to stderr: the CLI drops Node.js's SQLite experimental warning.

<details><summary>Source</summary>

The test (`examples/docs/deploy/docker/container-command.test.ts`) checks the stages, entrypoint, default command and compose file against the files. The CLI drops the SQLite warning (`packages/cli/src/quiet-sqlite-warning.ts:12-22`).

</details>

## What the image contains

| Part | In the image |
| --- | --- |
| Base | `node:22-bookworm-slim`, with `NODE_ENV=production` |
| `/app` | The self-contained CLI bundle (`packages/cli/dist-bundle/`: `omega-launch.cjs`, `omega.mjs`, chunks, thin `package.json`, `README.md`, and third-party notices), with normalized read-only permissions (`a+rX,go-w`) and no monorepo `node_modules`, source, tests, `docs/`, `examples/`, or `scripts/` |
| Built code | Bundled from a clean multi-stage build inside the image; nothing from your host's `dist/` |
| User | `node` (uid 1000), which owns `/app` and can write `/app/.omega`; `HOME` is `/home/node`, so `~/.omega` is `/home/node/.omega` |
| Ports and health check | None declared. The default `help` command opens no listener; `omega web`, `omega serve` and `omega dev` open one |
| Left out | `.git`, `.github`, your `node_modules` and `dist/`, `.env` files other than the root `.env.example`, `backup.json`, `memory-backup.json`, `*-backup.json` and every `.omega/` |

To update, rebuild the image from a newer checkout. The container is not a git checkout. With no valid release source from `OMEGA_RELEASE_BASE_URL`, the user config's `releaseBaseUrl` or an accepted installer record, `omega update` prints `no release server is configured, so there is nothing to check (no network request was made)` and exits 1.

<details><summary>Source</summary>

The install is classified as a git checkout only when its entry script is inside a git repository (`packages/cli/src/update/update-command.ts:72-98`), and `.dockerignore` leaves `.git` out. The release server has no default; a valid environment URL takes precedence over the persisted `releaseBaseUrl` (`packages/cli/src/update/release-source.ts:29`, `packages/cli/src/update/release-source.ts:114-121`, `packages/cli/src/update/release-source.ts:371-379`). An installer-recorded source is a fallback only for an install whose ownership check accepts it (`packages/cli/src/update/installer-release-source.ts:54-88`). With no source, a user-invoked update exits 1 (`packages/cli/src/update/update-command.ts:318-320`, `packages/cli/src/update/update-command.ts:379-386`). The default help command prints and returns (`packages/cli/src/cli-main.ts:854-862`); `omega web` opens its HTTP listener (`packages/cli/src/web-command.ts:579-581`, `packages/cli/src/web-command.ts:1624-1634`), `omega serve` starts the agent server (`packages/cli/src/serve-command.ts:232-242`, `packages/agent-server/src/serve/agent-server.ts:488-503`), and `omega dev` starts Studio (`packages/cli/src/dev/dev-command.ts:308-317`, `packages/cli/src/dev/dev-start.ts:205-216`).

</details>
