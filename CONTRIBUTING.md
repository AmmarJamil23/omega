# Contributing to Omega

Omega is the public framework repository: the runtime, CLI, SDKs, providers, schemas, harnesses and examples. Everything a contribution needs is in this repository. It must build and test here without any private code, credentials or hosted service.

## Your first change

You need Node.js 22.18 or later, pnpm 10.12.1 and Git. Node 25 and later do not ship `corepack`, so install pnpm directly. [Installation](docs/public-docs/get-started/installation.md) has the details:

```bash
npm install -g pnpm@10.12.1
git clone https://github.com/future-agi/omega.git
cd omega
pnpm install --frozen-lockfile
pnpm build
```

Then make your change and check it:

1. **Run the narrow checks first**, for the package you changed: `pnpm --filter <package> test`, `pnpm --filter <package> typecheck`, and `pnpm lint` (for example `pnpm --filter ./packages/core test`).
2. **Run the full gate before you open a pull request:** `pnpm verify`. It is what CI runs on every pull request. It runs the product-boundary, repository-hygiene, contract-drift and env-contract checks, builds every package, runs the developer-guide examples and the memory-doc checks, then typechecks and tests the workspace (the `verify` script in the root `package.json`). It needs no model key.
3. **If you touched docs, examples or a cookbook,** also run the docs gates (`pnpm docs:check`; see [Documentation](#documentation)). If you touched the Studio page, also run its browser suite (build the CLI with `pnpm --filter "@omega/cli..." build`, install Playwright's browsers, then run `pnpm --filter @omega/studio-ui test:e2e`).
4. **Fill in the pull request template.** List the commands you ran and their outcome, and say plainly which checks you did not run and why. An honest gap is fine; an unstated one is not.

### Machine prerequisites for running the full test suite (Linux / Ubuntu)

On a stock Linux or Ubuntu machine, three environment prerequisites avoid false failures when running the entire workspace test suite (`pnpm test` / `pnpm verify` / `pnpm test:bench`):

1. **Set `umask 022` before running tests.** Ubuntu's default user umask (`0002`) creates group-writable temporary files, which security-hardened bench and file-permission tests refuse. Run `umask 022` in your shell before `pnpm test` or `pnpm test:bench`.
2. **Install Chromium together with its OS libraries.** Installing only the browser binary misses shared libraries (`libnss3`, `libgbm1`, etc.) on fresh Linux hosts. Run `pnpm --filter ./packages/browser-tools-provider exec playwright install --with-deps chromium`.
3. **Prepare a Python ASGI virtual environment for bridge tests (`ASGI_TEST_VENV`).** `@omega/studio-adapter-bridge` tests that exercise Python ASGI agents expect a venv with `fastapi` and `uvicorn`. Create one with `python3 -m venv .venv-asgi && .venv-asgi/bin/pip install fastapi uvicorn httpx` and export `ASGI_TEST_VENV="$PWD/.venv-asgi"` before running bridge tests.

### Pre-commit hook and secret scanning

This repository ships a pre-commit hook in `.githooks/pre-commit` that enforces a real Git author identity and runs `gitleaks` against staged changes.

- **Enable the hook (per checkout):** run `git config core.hooksPath .githooks`.
- **Install `gitleaks` (required once the hook is enabled):** on macOS run `brew install gitleaks`; on Linux install a release binary from [github.com/gitleaks/gitleaks/releases](https://github.com/gitleaks/gitleaks/releases) onto your `PATH`.
- **Explicit one-off bypass** (only if `gitleaks` is unavailable locally; CI still scans every pull request): run `OMEGA_SKIP_GITLEAKS=1 git commit -m "..."`.

### Formatting and linting

House formatting rules live in [`.editorconfig`](.editorconfig) (UTF-8, LF line endings, 2-space indentation for TypeScript/JavaScript/JSON/YAML/Markdown, 4-space indentation for Python, final newline, no trailing whitespace). Run `pnpm lint` (or `pnpm format:check`) to verify formatting, JSON manifests, and hygiene rules before opening a pull request.

`pnpm test` runs the workspace tests after the build. It excludes `*.live.test.ts` even when your shell has provider credentials. The CLI keeps its TUI and Hub checks in separate serial groups. To deliberately run a CLI live proof, use `pnpm --filter ./packages/cli test:live` with that test's documented authorization flag and credentials; default tests never opt you into it.

Two ways the suites mislead under load. A package build replaces `dist/` file by file, so a test that imports a package while that package is building can load a mix of old and new files and fail with a missing-export error; do not build and test the same checkout at the same time. The TUI tests can time out under heavy CPU load. Re-run a failing file on its own before believing it.

Tests never sign in to anything. A test must not open a browser, read the macOS Keychain, or start the real `codex` or `claude` CLI: on a developer's machine each of those opens a sign-in window or an OS prompt. The sign-in guard (`scripts/lib/no-sign-in-guard.mjs`) enforces this. Every package's vitest setup (`packages/core/vitest.setup.ts`), the docs snippet runner, the cookbook runner, the docs output checker, the developer-guide examples runner (`pnpm check:guide-examples`), the memory-doc snippet runner (`pnpm check:memory-snippets`), `pnpm test:sdk-examples` and `pnpm docs:mcp-test` load it, and it fails the test or example that tried, naming the command. It looks through `env`, `sudo`, `npx`, `pnpm exec` and similar launchers. It also reaches the Node processes a test starts, such as the built CLI: they load the guard through `NODE_OPTIONS` and report each refusal back, so the test fails even when it ignores the child's exit status. Two cases stay outside it: a child started with an explicit environment that drops `NODE_OPTIONS`, and a command that a non-Node program (a shell script, Python) runs by itself. Inject the seam instead: pass `openBrowser` to an OAuth flow, `keychainRead` to a credential reader, or put a stand-in `codex` or `claude` in a temp directory first on `PATH` (a stand-in under the temp directory or the checkout is allowed; anything under `node_modules` counts as the real CLI). A test fails if a package that runs vitest has no config loading that setup. The guard's own tests: `pnpm --filter ./packages/core exec vitest run src/sign-in-guard.test.ts` and `node --test scripts/lib/no-sign-in-preload.test.mjs`. The two example runners' tests break an example on purpose and check that the runner goes red: `node --test docs/developer-guide/examples/run-all.test.mjs docs/memory/scripts/check-snippets.test.mjs`.

## Where a change belongs

Read [ARCHITECTURE.md](ARCHITECTURE.md) and the [open-core boundary](docs/OPEN-CORE-BOUNDARY.md) before you move code between packages or add a dependency.

This repository holds the public runtime, its providers, schemas, examples, harnesses and the local CLI. The hosted control plane, the managed servers and daemons, authentication, organization management, billing, deployment and the product apps belong to the separate, private repository that builds the hosted Future AGI product, and are not accepted here. If a change you want needs hosted behaviour, open an issue or a discussion and describe the public contract it would need.

Check for concurrent work before broad moves, and do not revert changes you did not make.

## Reading fields of a caller's objects

Read a field of an object a caller hands in (options, a record, a tool definition, a decision) as the object declares it, never from `Object.prototype` or a Proxy's `get` trap. Use `ownField` or `holdsField` (`packages/core/src/own-fields.ts`), or `restrictingField` (`packages/core/src/declared-field.ts`) where an absent field would widen access: it refuses a field only a Proxy's traps answer.

These read a Proxy, and an object with a Proxy among its prototypes, through its property descriptors (`descriptorRead`): a data property's value, or an accessor run once with the object as `this`. They never take a `get` trap's answer, and never a field only `Object.prototype` holds. Ask a Proxy's trap only where the Proxy must answer it, as `descriptorRead`'s comparison does.

A memory record's tenancy ids must be the record's own: `restrictingOwnField` refuses one only a class's prototype or an `Object.create` base holds, without running its getter. `pnpm check:no-proto-reads` fails a new read that `Object.prototype` can answer.

## Contract changes

Public exports, schemas, CLI behaviour, provider contracts and generated client contracts are compatibility surfaces. Avoid breaking existing consumers without a new versioned contract or a documented major-version path. Additive changes must be optional to older consumers where practical. Breaking changes need migration guidance, tests and an explicit compatibility decision.

API reports cover all **25 published packages** (the 24 published libraries plus `@omega/cli`, tracked across `api-reports/` and `release/distribution.json`). API Extractor lives in its own isolated lockfile under `tools/api-extractor`; install it once with `npm ci --ignore-scripts --prefix tools/api-extractor`, then build (`pnpm build`) and run `pnpm check:api-reports`.

Whenever you change a public export of any published package, regenerate its API report with `pnpm api:reports` (which also updates the stability summary on the versioning page) and add a changeset matching the required semver bump. [.changeset/README.md](.changeset/README.md) has the format, and [Versioning](docs/public-docs/help/versioning.md) the promise it keeps.

Do not publish private routes, credentials, tenancy rules, commercial behaviour or implementation-only types through a public contract. A public client may model a service protocol; it must not expose private operational logic.

## Documentation

Update the user-facing documentation with the change. The public docs live in `docs/public-docs/`, the runnable recipes in `examples/cookbook/`. The rules:

- **Code in a page comes from a file a test runs.** A `js`, `ts`, `json` or `py` block carries an `<!-- include: path#Lx-Ly -->` marker and must match those lines exactly.
- **Cite source as a repo-relative `path/file.ts:line`.**
- **Every cookbook runs keyless**, and its test asserts what the recipe does, not only that it exits 0. How to add one is in the [cookbook README](examples/cookbook/README.md#add-a-cookbook).
- **Keep claims tied to evidence you can reproduce.** Do not present a fixture, a simulation or a plan as a measured result, and mark anything that needs a hosted Omega server as such.

Run the docs gates on what you changed:

```bash
node scripts/check-public-docs.mjs --paths <your pages>   # includes, citations, links; --fix syncs include blocks
node examples/cookbook/run-all.mjs                         # every cookbook test, keyless
node docs/public-docs/site/build.mjs                       # the docs site; fails on a broken link or anchor
```

[This docs site](docs/public-docs/site/README.md) explains how the site is built.

## Share what you built

Pick the route that fits what you have. New to sharing? [Share your agent, team or skill](docs/public-docs/tutorials/share-your-agent.md) walks through it end to end.

| You have | Do this | What CI checks |
| --- | --- | --- |
| Something to show | Post it in [Show and tell](https://github.com/future-agi/omega/discussions/categories/show-and-tell), a category of this repository's Discussions. The form asks for a link and a demo. Tick "Add it to the Hub for me" and a maintainer can open the Hub pull request for you | Nothing |
| An app, agent, team, skill, plugin, MCP server or workflow others can copy and run | In a pull request of its own, add an Omega Hub entry: `omega hub new <id> --kind <kind> --author <your-github-handle>`, put your files in `hub/<id>/`, then `omega hub check <id> --record` and commit the folder ([Use the Omega Hub](docs/public-docs/how-to/tools/use-the-omega-hub.md), [hub/README.md](hub/README.md)) | `omega hub check` on every entry: the manifest, the files, self-contained imports, key names and no values, wording, the README, the keyless test under the sign-in and network guards, and a fresh run against the recording. In a pull request also: one community entry per pull request, and you are its author. CI also scaffolds one entry from each template `omega hub new` writes from (base, mcp, plugin, skill) and runs `omega hub check` on it |
| A recipe that belongs in the docs | Add a cookbook recipe with a keyless test ([Add a cookbook](examples/cookbook/README.md#add-a-cookbook)) | The recipe runs with no key, and its page passes the docs gates |

**Skills.** A skill is a folder with a `SKILL.md`, in the Agent Skills format that the skills under `skills/` use. Omega agents load such folders ([Skills](docs/public-docs/integrations/tools/skills.md)).

**Plugins.** A plugin is a folder with an `omega.plugin.json` that declares an MCP server. It installs from a local directory, after the user reads what it will run ([Plugins and capability packs](docs/public-docs/integrations/plugins-and-packs.md)).

A maintainer reviews every Hub entry before it is merged; CI runs its keyless path, not the models it lists for live runs. Once merged, the entry gets a Discussion in the Hub category, where readers like it with a thumbs-up. Tag your repository with the topic `built-with-omega` as well.

## Security

Follow [SECURITY.md](SECURITY.md) for secret handling. Report vulnerabilities privately as it describes, never in a public issue or pull request.

## For maintainers: changes that span the private repository

This section applies only to maintainers with access to the private product repository. Outside contributors cannot clone it and never need it.

For cross-repository development, clone the repositories as siblings:

```text
parent/
  omega/
  product/        # the private product repository
```

Use a package-manager link, override or packed artifact in the private repository to test a local `omega` change. This repository must not import from a sibling private checkout, reach into its build output, or require its environment, secrets or fixtures. The private repository may use a sibling link during development, but production integration must pin a declared compatible public package or revision.

Recommended order for a shared change:

1. Define and test the public contract in `omega`.
2. Add compatibility fixtures and a migration or rollback note when applicable.
3. Build the affected public packages.
4. Link or override that build in the private repository and run its focused integration checks there.
5. Release or pin the public version, then update the private dependency range.

## Licensing

This repository is Apache-2.0; see [LICENSE](LICENSE). By contributing you agree your contribution is licensed under those terms. Every package manifest declares `"license": "Apache-2.0"`; keep new packages consistent.

Workspace manifests carry `"private": true` to prevent accidental publication from the checkout. That is separate from licensing and from the public release artifacts: the CLI is `@future-agi/omega`, and the libraries use the `omega-` prefix under the `@future-agi` scope. Publishing to a registry remains an explicit owner decision. Do not clear `private` as part of an unrelated change.
