# Ecosystem commands

One file per language, `<ecosystem>.org.yaml`. Each holds the commands that shared CI runs for that language, so a repository can run the same checks before a push. A repository's own record then holds only what differs.

The files follow the [ecosystem-commands contract](https://github.com/melodic-software/claude-code-plugins/blob/main/docs/contracts/ecosystem-commands/README.md), which owns the keys, the schema and the order of the layers.

## Readers

- `/toolchain:check` and `/toolchain:lint` run the commands.
- `code-metrics` reads `globs` as its list of files per language.

## Delivery

The sync copies each file to `docs/conventions/ecosystems/<ecosystem>.org.yaml`. Each language is a component of its own in [`sync-manifest.yml`](../../distribution/sync-manifest.yml), so a repository gets only the languages it uses. The readers take the file from the repository's own checkout, so it has to be there: no package or shared workflow can deliver it.

This repository holds the same copies in `docs/conventions/ecosystems/`. The test compares them with the files here.

## Change a command

Edit the file here, copy it to `docs/conventions/ecosystems/`, and run the test. Change a command only to follow shared CI: the owner is the action in [`ci-workflows`](https://github.com/melodic-software/ci-workflows/tree/main/.github/actions) that runs the tool. Each `install-hint` line names that owner in the form `melodic-software/<repository> <path>`.

- **`enabled: true`.** Every file states it, because a repository that gets the file can require the key.
- **No exclusions.** The caller chooses `<files>`. An exclusion can hide a file that shared CI reads.
- **No versions.** The owner in the `install-hint` line holds the version.
- **One line for each value.** `code-metrics` ignores a file that holds a block scalar (`|` or `>`).
- **No tests.** `test-cmd` is `null`, except for Go, where shared CI runs the tests.
- **Shared configuration.** Commands read it from a checkout of this repository: `STANDARDS_DIR`, else the clone under the `ghq` root. Where CI prefers the repository's own file, the command does too.

To undo a change, revert it here. The next sync brings the old file back.

## What a repository sets itself

Its `docs/conventions/ecosystems/<ecosystem>.yaml` holds only the keys that differ, and is deleted when none does. A list replaces the shared list. A repository that sets a command listed under `requires` also sets that `requires` entry: its own list, or `null`.

## Not covered

These checks of shared CI are in no record. A pull request still runs them.

- `knip` and `tombi`, and the check of `automation.json` against its schema
- the complexity preset for Go
- the `zizmor` audits that call GitHub
- the checks that compare a change with its base branch, such as file length and managed files

In a pull request the static-analysis tools report only new findings. A local run reports old ones in the same files too.

## Test

```sh
npm ci --prefix distribution
node --test components/ecosystem-commands/ecosystem-commands.test.mjs
```

The test needs Python, and checkouts of `ci-workflows` and `claude-code-plugins`: `CI_WORKFLOWS_DIR` and `CLAUDE_CODE_PLUGINS_DIR`, else the clones under the `ghq` root. It fails when a record breaks the schema, cannot be read by `code-metrics`, names a path that does not exist, runs a tool whose owner does not use it, or holds a version. In this repository's own records it also checks the configuration files that the commands name.
