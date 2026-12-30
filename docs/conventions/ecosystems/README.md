# Ecosystem commands

`<ecosystem>.org.yaml` holds the organization's shared CI check commands for one language or concern; a repository's `<ecosystem>.yaml` holds only keys that differ (delete the file when none differs). Organization records live only here and are never copied downstream. `code-metrics` reads `globs` as its list of files per language.

## Change a command

Change a command only to match the owning action in [`ci-workflows`](https://github.com/melodic-software/ci-workflows/tree/main/.github/actions). [`ecosystem-commands.test.mjs`](ecosystem-commands.test.mjs) enforces record shape and checkout parity; judgment rules it cannot decide:

- **No tests:** `test-cmd` is `null`, except Go, where shared CI runs tests.
- **Shared configuration:** Where CI layers repository config over shared rules, commands use the same wrappers ([`components/biome/biome.sh`](../../../components/biome/biome.sh), [`components/ruff/ruff.sh`](../../../components/ruff/ruff.sh)).
- **Overrides:** A list key in `<ecosystem>.yaml` replaces the shared list; overriding a command listed under `requires` must also set that `requires` entry (a list or `null`).

## Coverage differences

Local runs cover only tools named in `install-hint` and report pre-existing findings in checked files. Pull requests run the full [`run-checks.yml`](https://github.com/melodic-software/ci-workflows/blob/main/.github/workflows/run-checks.yml) set and report only new static-analysis findings.

`node --test docs/conventions/ecosystems/ecosystem-commands.test.mjs` requires a `ci-workflows` checkout at `CI_WORKFLOWS_DIR` (or under `ghq.root`) and `distribution/node_modules` installed.
