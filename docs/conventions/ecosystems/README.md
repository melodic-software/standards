# Ecosystem commands

One file per language or concern, `<ecosystem>.org.yaml`, is the organization's record. It holds the commands that shared CI runs for it, so a repository can run the same checks before a push. A repository's own record, `<ecosystem>.yaml`, then holds only what differs. The `<ecosystem>.yaml` files in this folder are this repository's own.

The files follow the [ecosystem-commands contract](https://github.com/melodic-software/claude-code-plugins/blob/main/docs/contracts/ecosystem-commands/README.md), which owns the keys, the schema and the order of the layers.

## Readers

- `/toolchain:check` and `/toolchain:lint` run the commands. `/toolchain:check` never runs `yaml` or `cross-cutting`, and `/toolchain:lint` runs no `gates`, so nothing runs a gate of those two records. A check that both skills must run needs a record of its own with a `check-cmd`, as `workflow-policies` has.
- `code-metrics` reads `globs` as its list of files per language.

## One source

The organization's records are only in this folder. Nothing copies them to another repository: a copy would be a second source. The contract says how a reader finds them.

## Change a command

Edit the file here and run the test. Change a command only to follow shared CI: the owner is the action in [`ci-workflows`](https://github.com/melodic-software/ci-workflows/tree/main/.github/actions) that runs the tool. Each `install-hint` line names that owner in the form `melodic-software/<repository> <path>`.

- **`enabled: true`.** Every file states it, so that `enabled: false` in a user-global file, a lower layer, cannot turn the language off.
- **No exclusions.** The caller chooses `<files>`. An exclusion can hide a file that shared CI reads.
- **No versions.** The owner in the `install-hint` line holds the version.
- **One line for each value.** `code-metrics` ignores a file that holds a block scalar (`|` or `>`).
- **No tests.** `test-cmd` is `null`, except for Go, where shared CI runs the tests.
- **Shared configuration.** Commands read it from a checkout of this repository: `STANDARDS_DIR`, else the clone under the `ghq` root. Each one starts with the same text, which exports origin's default branch there, as last fetched, to a temporary folder, so it does not matter what is checked out. In a folder that is not a clone, or has no such branch, a command reads the files of the folder. A command that runs a script of `ci-workflows` reads that checkout (`CI_WORKFLOWS_DIR`) in the same way. The npm packages of `workflow-policies` come from the checkout. Where CI prefers the repository's own file, the command does too. Biome runs through [`components/biome/biome.sh`](../../../components/biome/biome.sh), which puts the repository's own file on top of the shared rules, and Ruff through [`components/ruff/ruff.sh`](../../../components/ruff/ruff.sh), which passes the repository's lowest Python version to the shared rules.

## What a repository sets itself

Its `docs/conventions/ecosystems/<ecosystem>.yaml` holds only the keys that differ, and is deleted when none does. A list replaces the shared list. A repository that sets a command listed under `requires` also sets that `requires` entry: its own list, or `null`.

## Not covered

The records cover only the tools that their `install-hint` lines name, and `notes` says what a command leaves out. Shared CI runs more checks, so a clean local run does not mean a green pull request: [`run-checks.yml`](https://github.com/melodic-software/ci-workflows/blob/main/.github/workflows/run-checks.yml) and the `pr-run-checks-*.yml` files beside it run the full shared set.

In a pull request the static-analysis tools report only new findings. A local run reports old ones in the same files too.

## Test

```sh
npm ci --prefix distribution
node --test docs/conventions/ecosystems/ecosystem-commands.test.mjs
```

The test needs Python, and checkouts of `ci-workflows` and `claude-code-plugins`: `CI_WORKFLOWS_DIR` and `CLAUDE_CODE_PLUGINS_DIR`, else the clones under the `ghq` root. It fails when an organization record is missing, breaks the schema, cannot be read by `code-metrics`, names a path that does not exist, reads this repository in a way of its own, runs a tool whose owner does not use it, no longer checks with a tool that its `install-hint` names, excludes files, holds a version, or holds a gate that no skill runs. In this repository's own records it also checks the configuration files that the commands name, and that a command reads `ci-workflows` as merged.
