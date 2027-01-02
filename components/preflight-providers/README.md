# Preflight providers

Declarative [`preflight.provider.v1`](https://github.com/melodic-software/gh-preflight#configuration--external-providers-preflightproviderv1) provider manifest ([`manifest.json`](manifest.json)) and thin Node ESM entrypoint ([`provider.mjs`](provider.mjs)) exposing `melodic-software/standards` organization-specific checks to [`gh-preflight`](https://github.com/melodic-software/gh-preflight).

## Registered checks

[`manifest.json`](manifest.json) owns each check's summary, profile, surfaces and globs.

| Check ID | Engine |
| --- | --- |
| `runner-roles` | [`check-runner-roles.mjs`](../runner-roles/check-runner-roles.mjs) |
| `vars-registry` | [`check-vars-registry.mjs`](../configuration-switches/check-vars-registry.mjs) |
| `policy-ratchets` | [`check-policy-ratchets.mjs`](../policy-ratchets/check-policy-ratchets.mjs) |
| `workflow-policies` | [`workflow-contracts.mjs`](../workflow-contracts/workflow-contracts.mjs) + [`concurrency-policy.mjs`](../concurrency-policy/concurrency-policy.mjs) |
| `naming-lint` | [`naming-lint.mjs`](../github-actions-conventions/naming-lint.mjs) |
| `managed-files-guard` | [`managed-files-guard.mjs`](managed-files-guard.mjs) (uses [`dest-paths-index.mjs`](../../distribution/dest-paths-index.mjs) / [`dest-paths.json`](../../distribution/dest-paths.json)) |
| `glossary-policy` | [`check-glossaries.mjs`](../glossary-policy/check-glossaries.mjs) |
| `adr-policy` | [`check-adrs.mjs`](../adr-policy/check-adrs.mjs) |
| `exec-bit` | [`exec-bit.mjs`](exec-bit.mjs) |
| `pre-commit-content` | [`pre-commit-content.mjs`](pre-commit-content.mjs) (delegates to [`pre-commit-content.sh`](../lefthook/guardrails/pre-commit-content.sh) + [`pre-push-content.sh`](../lefthook/guardrails/pre-push-content.sh)) |
| `comment-lint` | [`comment-lint.mjs`](comment-lint.mjs) (delegates to [`comment-lint.sh`](../lefthook/comment-lint/comment-lint.sh), [`comment-lint-ci.sh`](../lefthook/comment-lint/comment-lint-ci.sh), and [`comment-hygiene.mjs`](comment-hygiene.mjs)) |
| `lychee-offline` | [`lychee-offline.mjs`](lychee-offline.mjs) (`lychee --offline` layered with [`lychee.toml`](../../lychee.toml) + `automation.json`) |
| `ty` | [`ty-check.mjs`](ty-check.mjs) (`ty check` layered with [`components/ty/ty.toml`](../ty/ty.toml) + `automation.json`) |
| `go-test` | [`go-test.mjs`](go-test.mjs) (`go test` in the [packages](../go-analysis/go-packages.mjs) of the changed Go files) |
| `max-file-lines` | [`max-file-lines.mjs`](max-file-lines.mjs) (wraps [`check-max-file-lines.mjs`](../max-file-lines/check-max-file-lines.mjs)) |
| `automation-schema` | [`automation-schema.mjs`](automation-schema.mjs) |
| `biome` | [`static-analysis.mjs`](static-analysis.mjs) (the same code as `static-analysis`, for `biome` only). Without `automation.json`, `biome.json` and `biome.jsonc`, it does not run |
| `ruff` | [`ruff-check.mjs`](ruff-check.mjs) (`ruff check` layered with [`ruff.toml`](../../ruff.toml) + `automation.json`) |
| `knip` | [`static-analysis.mjs`](static-analysis.mjs) (the same code as `static-analysis`, for `knip` only, so that it fits the time budget of the pre-push hook) |
| `gltf` | [`static-analysis.mjs`](static-analysis.mjs) (the same code as `static-analysis`, for `gltf` only) |
| `static-analysis` | [`static-analysis.mjs`](static-analysis.mjs) (runs `resolve-run-checks-options` and `check-static-analysis` of `ci-workflows`, so a local run and CI use the same code and settings) |
| `language-coverage` | [`language-coverage.mjs`](language-coverage.mjs) (delegates to [`check-language-coverage.mjs`](../check-defaults/check-language-coverage.mjs) + [`language-coverage.json`](../check-defaults/language-coverage.json)) |
| `filter-coverage` | [`filter-coverage.mjs`](filter-coverage.mjs) (delegates to `ci-workflows` `check-filter-coverage`, with the inputs that the repository's own workflow passes) |

## PR contract policy

`prContractPolicy` in [`manifest.json`](manifest.json) supplies the organization's required PR sections to every repository (whether or not it has a repository-local `PULL_REQUEST_TEMPLATE.md`; see [`../pr-convention-policy/README.md`](../pr-convention-policy/README.md)). [`gh-preflight`](https://github.com/melodic-software/gh-preflight#external-provider-manifest-preflightproviderv1) and the [`check-contract` gate in `ci-workflows`](https://github.com/melodic-software/ci-workflows/tree/main/.github/actions/pr-require-checks/check-contract) read it.

## Policies for the built-in checks

`checkPolicies` in [`manifest.json`](manifest.json) gives a check that `gh-preflight` brings along the policy file that the commit hook uses too:

- `actionlint`: a repository's own config replaces the entire shared [`.github/actionlint.yaml`](../../.github/actionlint.yaml). Needs a `gh-preflight` newer than `v0.9.0`.
- `editorconfig`: a repository's own checker config replaces the entire shared [`.editorconfig-checker.json`](../../.editorconfig-checker.json). The repository still needs `.editorconfig`. Needs a `gh-preflight` newer than `v0.9.0`.
- `hadolint`: always uses the shared [`.hadolint.yaml`](../../.hadolint.yaml) (never discovers a repository config). Needs a `gh-preflight` newer than `v0.9.0`.
- `markdownlint`: see [`../markdownlint/README.md`](../markdownlint/README.md) for layering and overrides. Needs a `gh-preflight` newer than `v0.7.0`.
- `powershell-analyzer`: a repository root's `PSScriptAnalyzerSettings.psd1` replaces the entire shared [`PSScriptAnalyzerSettings.psd1`](../../PSScriptAnalyzerSettings.psd1). Needs a `gh-preflight` newer than `v0.11.1`.
- `shellcheck`: a repository's own config replaces the entire shared [`.shellcheckrc`](../../.shellcheckrc). Requires ShellCheck `0.10.0` or later. Needs a `gh-preflight` newer than `v0.9.0`.
- `typos`: it is laid over a repository's own config. Needs a `gh-preflight` newer than `v0.7.0`.
- `yamllint`: always uses the shared [`.yamllint.yaml`](../../.yamllint.yaml) (never discovers a repository config). Needs a `gh-preflight` newer than `v0.9.0`.
- `zizmor`: a repository's own `.github/zizmor.yaml` is laid over it. Needs a `gh-preflight` newer than `v0.4.0`; older versions ignore the entry.

## Usage

Install dependencies inside the `melodic-software/standards` checkout once (`npm ci`; the checks that read YAML or a JSON Schema need them), register [`manifest.json`](manifest.json) in `~/.config/gh-preflight/config.json` (`providerManifests`) or `GH_PREFLIGHT_PROVIDERS`, then run:

```sh
gh preflight describe
gh preflight check --changed
```

`gh-preflight` runs these files from the checkout that the commit hooks keep in the repository, `.git/info/lefthook-remotes/standards-main`, so both apply the same rules. The registered clone then only supplies the installed packages, which that checkout lacks ([`configured-checkout.mjs`](configured-checkout.mjs)).

Direct wire-protocol invocation:

```sh
node components/preflight-providers/provider.mjs describe --repo .
printf '%s\n' .github/workflows/pr-require-checks.yml | \
  node components/preflight-providers/provider.mjs check --repo . --check runner-roles --files-stdin
```

## Inputs a caller may need to set

- **Visibility:** set `CI_REPOSITORY_VISIBILITY` or pass `--visibility`. Without it, `runner-roles` reports platform labels that only a public repository may use as a `warning`.
- **Base ref:** `preflight.provider.v1` has no base-ref token, so every check that compares with a base uses the default branch. Without one, it uses the base of `gh preflight check`, except in the checks that run the `static-analysis` engine. For a stacked branch, run each check through `provider.mjs` with `--base <ref>`. A check that compares fails when it finds no base, and `comment-lint` and `pre-commit-content` also fail when it holds no merge base, as a shallow clone may; the message gives a fetch or rebase command when one is likely to help, and always the command that leaves the check out, with the note that every other check that reports `no-merge-base` belongs in the same `--skip`.
- **Full run or changed files:** `gh preflight check --changed` sets `GH_PREFLIGHT_BASE_REF`, and a full run does not. A run with neither that variable nor `--base` is a full run.
  - `biome`, `knip`, `gltf` and `static-analysis` then give their tools the whole repository and no base. A tool in enforcing mode fails on every finding, old or new. Findings of a rule that blocks only new ones, and of a tool in `auto` mode without a ceiling, are warnings, also when they are new: only a run over changed files can tell, and fails on them.
  - `max-file-lines` fails on what the branch adds and warns about every other file over the cap.
  - `comment-lint` (except its hygiene scan), `pre-commit-content` and the rules of `policy-ratchets` that compare with a base judge only the difference with that base, in a full run too.
  - `gh preflight check --base <ref>` without `--changed` lists every file but sets the variable too, so these checks take it for a run over changed files. Leave out `--base` in a full run.
- **Repository:** set `PREFLIGHT_REPOSITORY` to `owner/name` when `origin` does not name the repository that `naming-lint`, `managed-files-guard` and `max-file-lines` must judge.
- **`ci-workflows` checkout:** `automation-schema` and `filter-coverage` read their rules from it, and `biome`, `knip`, `gltf` and `static-analysis` run its code. `ty` installs pinned packages with its code. The shared [`lefthook.yml`](../../lefthook.yml) lists it under `remotes` beside this repository, so Lefthook keeps `.git/info/lefthook-remotes/ci-workflows-main` and updates it once a day at the next hook; without a network the last state stays. After [version skew](#version-skew-between-the-checkouts) against `standards-main`, the check fetches both again. A branch of `ci-workflows` is judged by its own files. `PREFLIGHT_CI_WORKFLOWS_DIR` names another checkout, for example to check against a change of the same day. Where Lefthook has fetched none, a clone beside this repository is read as it is; without any, all of them except `ty` fail. `biome`, `knip`, `gltf` and `static-analysis` judge as CI did at that commit. They read `automation.json`, but not the `options-json` input of a repository's workflow.

A check that a changed file needs fails when its tool is missing, and says how to install it. A missing tool that no changed file needs has no effect. `comment-lint` without `python3` or `pygments` still runs its hygiene scan.

`ty` needs `uv` to see the packages that a `requirements.txt` beside the file or a `uv.lock` above it pins, as CI does. When they cannot be installed, it reports their imports as `Not checked`, with the command to install them: as errors when `uv` or the `ci-workflows` checkout is missing, and as warnings after a failed download. It still fails on every other type error.

In a worktree without `node_modules`, `knip`, and in a run over changed files also `biome`, install the packages of the lockfile once and keep them in `static-analysis-packages` in the Git folder that all worktrees share. An install after a changed lockfile removes what no check used for seven days.

## Version skew between the checkouts

Lefthook refreshes `standards-main` and `ci-workflows-main` each on its own clock, and `gh-preflight` refreshes only `standards-main`. So one checkout can hold a setting or name a file that the other does not know yet. [`checkout-version-skew.mjs`](checkout-version-skew.mjs) handles this version skew when a check fails because of it:

1. It fetches the newest `standards`, then the newest `ci-workflows`, into a new folder in `.git/info/fresh-checkouts`. A new key [reaches `ci-workflows` first](../check-defaults/README.md#delivery), so this order gives a pair that matches.
2. It runs the check once more, entirely from the new folder, and reports only that result.
3. It marks both checkouts as due, so Lefthook refreshes them at the next hook.

It never changes the files of a checkout, because another worktree may be reading them. Checks that fail at the same moment share one fetch, and for 15 seconds also a failed one. A check that passes or reports findings fetches nothing. Without a network the check fails, names the commit and date of each checkout, and says to run `lefthook install`, which refreshes both. A checkout that `PREFLIGHT_CI_WORKFLOWS_DIR` or `CI_WORKFLOWS_DIR` names is never refreshed. The next refresh deletes folders older than a day.

## Validation

```sh
npm run test:preflight-providers
```
