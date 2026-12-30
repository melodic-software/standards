# Check defaults

[`check-defaults.json`](check-defaults.json) says which checks `run-checks` runs in a repository that sets nothing, and in which mode static analysis runs: `staticAnalysis.mode`, unless `staticAnalysis.tools` names another mode for a tool. The keys of these settings are spelled as in `automation.json` under `checks`. The file also holds the [Git hook budget](#git-hook-budget). [`check-defaults.schema.json`](check-defaults.schema.json) lists every key and requires each one.

## Precedence

The first place that sets a value wins:

1. `options-json` in the calling workflow
2. the repository's `automation.json`
3. this file

So a repository states only what differs. In a pull request the stricter of the base branch and the change applies, as [ADR 0012 of `ci-workflows`](https://github.com/melodic-software/ci-workflows/blob/main/docs/adr/0012-judge-pull-request-checks-against-the-base-branch-settings.md) describes.

`zizmor` and `managedFilesGuard` are not keys of the `automation.json` schema. Set them in the calling workflow with `options-json`. The input `run-managed-files-guard` only turns `managedFilesGuard` on. `managedFilesGuard` is off here because the repositories that receive synced files switch it on in their caller; the others have nothing to guard or run it in a job of its own.

## Git hook budget

`gitHookBudgetMs` is the time in milliseconds that all jobs of one Git hook, such as `pre-commit`, may take together. It holds for every repository, so no `automation.json` can change it. [Check placement](../../standards/engineering/check-placement.md#the-rules) says what to do when a hook takes longer.

A Bash script sources [`git-hook-budget.sh`](git-hook-budget.sh) and calls `read_git_hook_budget_ms <variable>`. When the value cannot be read, the function prints why and fails. Never add a fallback number.

## Command timing

`commandTiming` holds the numbers of [command timing](../command-timing/README.md#verdict): how often a command is timed before and after a change, and which slowdown fails.

## What is not here

- **Ratchets:** the defaults of `checks.ratchets` are in [`policy.json`](../policy-ratchets/policy.json).
- **`checks.tools`:** this list says which tools an agent run installs. It is not a CI toggle, so do not trim it from an `automation.json` as a repeat of these defaults.
- **Detected checks:** `tsc`, `pyright`, `shfmt`, `psscriptanalyzer` and `dotnetFormat` have no fixed default. Each runs where the repository has the config or source files it needs.

## Delivery

The sync copies the file into `melodic-software/ci-workflows`, next to the `resolve-run-checks-options` action. CI does not read it from this repository at run time, because that action runs first and decides whether `standards` is downloaded at all. The Biome commit hooks read it here, in the checkout they run from. `gitHookBudgetMs` has no effect in that copy. Edit it here, never there.

## Language coverage registry

[`language-coverage.json`](language-coverage.json) (validated by [`language-coverage.schema.json`](language-coverage.schema.json) and enforced by [`check-language-coverage.mjs`](check-language-coverage.mjs)) maps every supported source extension to its deterministic formatter, linter, type/compiler check, dead-code scanner, and suppression ratchet, plus explicit `advisoryLanguages` and `nonCodeExtensions`. Any unmapped tracked extension fails closed with an onboarding fix message.

A `.tmpl` file is judged by the extension before `.tmpl`, so a template of an unknown type fails too.

A file without an extension passes in two cases only: its first line names a program in the `interpreters` of a language, or its name is listed in `filenames` or `nonCodeFilenames`. Only shell has `interpreters`, because the shell checks in the commit hook and in CI are the only ones that read the first line of a file.
