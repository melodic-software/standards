# Check defaults

[`check-defaults.json`](check-defaults.json) says which checks `run-checks` runs in a repository that sets nothing, and in which mode static analysis runs: `staticAnalysis.mode`, unless `staticAnalysis.tools` names another mode for a tool. Its keys are spelled as in `automation.json` under `checks`. [`check-defaults.schema.json`](check-defaults.schema.json) lists every key and requires each one.

## Precedence

The first place that sets a value wins:

1. `options-json` in the calling workflow
2. the repository's `automation.json`
3. this file

So a repository states only what differs. In a pull request the stricter of the base branch and the change applies, as the [automation policy](https://github.com/melodic-software/ci-workflows/blob/main/docs/automation-policy.md#a-change-cannot-loosen-its-own-checks) describes.

`zizmor` and `managedFilesGuard` are not keys of the `automation.json` schema. Set them in the calling workflow: `options-json` as above, or the inputs `run-zizmor` and `run-managed-files-guard`, which turn a check on when this file has it off. `zizmor` is off here because most repositories run it in a job of its own, through `pr-audit-workflows.yml`, and would run it twice; the others switch it on in their caller. `managedFilesGuard` is off here because the repositories that receive synced files switch it on in their caller; the others have nothing to guard or run it in a job of its own.

## What is not here

- **Ratchets:** the defaults of `checks.ratchets` are in [`policy.json`](../policy-ratchets/policy.json).
- **`checks.tools`:** this list says which tools an agent run installs. It is not a CI toggle, so do not trim it from an `automation.json` as a repeat of these defaults.
- **Detected checks:** `tsc`, `pyright`, `shfmt`, `psscriptanalyzer` and `dotnetFormat` have no fixed default. Each runs where the repository has the config or source files it needs.

## Delivery

The sync copies the file into `melodic-software/ci-workflows`, next to the `resolve-run-checks-options` action. It is not read from this repository at run time, because that action runs first and decides whether `standards` is downloaded at all. Edit it here, never there.
