# Preflight providers

Declarative [`preflight.provider.v1`](https://github.com/melodic-software/gh-preflight#configuration--external-providers-preflightproviderv1) provider manifest ([`manifest.json`](manifest.json)) and thin Node ESM entrypoint ([`provider.mjs`](provider.mjs)) exposing `melodic-software/standards` organization-specific checks to [`gh-preflight`](https://github.com/melodic-software/gh-preflight).

## Registered checks

| Check ID | Profile | Surfaces | Engine |
| --- | --- | --- | --- |
| `runner-roles` | `fast`, `full` | `workflows` | [`check-runner-roles.mjs`](../runner-roles/check-runner-roles.mjs) |
| `vars-registry` | `fast`, `full` | `workflows`, `actions`, `repo-vars` | [`check-vars-registry.mjs`](../configuration-switches/check-vars-registry.mjs) |
| `policy-ratchets` | `fast`, `full` | `code`, `docs`, `workflows` | [`check-policy-ratchets.mjs`](../policy-ratchets/check-policy-ratchets.mjs) (includes `literal-ban` and `model-version`) |
| `workflow-policies` | `fast`, `full` | `workflows` | [`runner-policy.mjs`](../runner-policy/runner-policy.mjs) + [`concurrency-policy.mjs`](../concurrency-policy/concurrency-policy.mjs) |
| `naming-lint` | `fast`, `full` | `workflows`, `actions`, `yaml` | [`naming-lint.mjs`](../github-actions-conventions/naming-lint.mjs) |
| `managed-files-guard` | `fast`, `full` | `all` | [`managed-files-guard.mjs`](managed-files-guard.mjs) (uses [`dest-paths.mjs`](../../distribution/dest-paths.mjs) / [`dest-paths.json`](../../distribution/dest-paths.json)) |
| `merge-risk` | `fast`, `full` | `all` | [`merge-risk.mjs`](merge-risk.mjs) (delegates to `ci-workflows` `preview-merge-risk.ts` + `policy-matrix.ts`) |
| `glossary-policy` | `fast`, `full` | `docs`, `glossaries` | [`check-glossaries.mjs`](../glossary-policy/check-glossaries.mjs) |
| `exec-bit` | `fast`, `full` | `scripts`, `code` | [`exec-bit.mjs`](exec-bit.mjs) (shebang vs git index/filesystem executable bit) |
| `pre-commit-content` | `fast`, `full` | `code`, `docs`, `security` | [`pre-commit-content.mjs`](pre-commit-content.mjs) (delegates to [`pre-commit-content.sh`](../lefthook/guardrails/pre-commit-content.sh) + [`pre-push-content.sh`](../lefthook/guardrails/pre-push-content.sh)) |
| `comment-lint` | `fast`, `full` | `code` | [`comment-lint.mjs`](comment-lint.mjs) (delegates to [`comment-lint.sh`](../lefthook/comment-lint/comment-lint.sh), [`comment-lint-ci.sh`](../lefthook/comment-lint/comment-lint-ci.sh), and [`comment-hygiene.mjs`](comment-hygiene.mjs), one `awk` for all files) |
| `lychee-offline` | `fast`, `full` | `docs` | [`lychee-offline.mjs`](lychee-offline.mjs) (`lychee --offline` layered with [`lychee.toml`](../../lychee.toml) + `automation.json`) |
| `ty` | `fast`, `full` | `python` | [`ty-check.mjs`](ty-check.mjs) (`ty check` layered with [`components/ty/ty.toml`](../ty/ty.toml) + `automation.json`) |
| `max-file-lines` | `fast`, `full` | `code`, `docs` | [`max-file-lines.mjs`](max-file-lines.mjs) (wraps [`check-max-file-lines.mjs`](../max-file-lines/check-max-file-lines.mjs)) |
| `automation-schema` | `fast`, `full` | `config` | [`automation-schema.mjs`](automation-schema.mjs) (validates `automation.json` against `ci-workflows/schemas/v1/automation.schema.json`) |
| `biome` | `fast`, `full` | `javascript`, `typescript`, `json` | [`biome-check.mjs`](biome-check.mjs) (`biome check` layered with [`components/biome/biome.json`](../biome/biome.json) + `automation.json`) |
| `ruff` | `fast`, `full` | `python` | [`ruff-check.mjs`](ruff-check.mjs) (`ruff check` layered with [`ruff.toml`](../../ruff.toml) + `automation.json`) |
| `knip` | `full` | `javascript`, `typescript` | [`knip-check.mjs`](knip-check.mjs) (`knip --reporter json`, whole-project unused exports/deps) |
| `language-coverage` | `fast`, `full` | `all` | [`language-coverage.mjs`](language-coverage.mjs) (delegates to [`check-language-coverage.mjs`](../check-defaults/check-language-coverage.mjs) + [`language-coverage.json`](../check-defaults/language-coverage.json)) |

## PR Contract Policy SSOT

[`manifest.json`](manifest.json) declares `"prContractPolicy": "../pr-convention-policy/policy.json"` so `gh-preflight describe`, `gh-preflight pr`, `gh-preflight pr scaffold`, and `gh-preflight pr create` inherit the organization's canonical required PR headings (`Summary`, `Fix`, `Verification`) and section guidance whenever a repository does not define a custom `PULL_REQUEST_TEMPLATE.md`. Local preflight also accepts `## Changes` as an alias for `## Fix` via `sectionAliases`; `## Fix` remains the canonical heading recognized by the `ci-workflows` `check-contract` gate until alias support ships there.

## Policies for the built-in checks

[`manifest.json`](manifest.json) declares `checkPolicies`: for each check that `gh-preflight` brings along, the policy file it applies to every repository. `zizmor` uses [`.github/zizmor.yaml`](../../.github/zizmor.yaml), the file that the commit hook and CI use too. A repository's own `.github/zizmor.yaml` is laid over it. This needs a `gh-preflight` newer than `v0.4.0`; older versions ignore the entry. `typos` uses [`_typos.toml`](../../_typos.toml), again as the commit hook does; `typos` lays it over a repository's own config. This needs a `gh-preflight` newer than `v0.7.0`.

## Usage

Install dependencies inside the `melodic-software/standards` checkout once (`npm ci`, required for `runner-roles`, `workflow-policies`, and `naming-lint`), register [`manifest.json`](manifest.json) in `~/.config/gh-preflight/config.json` (`providerManifests`) or `GH_PREFLIGHT_PROVIDERS`, then run:

```sh
gh preflight describe
gh preflight check --changed
```

Direct wire-protocol invocation:

```sh
node components/preflight-providers/provider.mjs describe --repo .
printf '%s\n' .github/workflows/pr-require-checks.yml | \
  node components/preflight-providers/provider.mjs check --repo . --check runner-roles --files-stdin
```

## Provider defaults

- `runner-roles`: resolves repository visibility from `--visibility` or `CI_REPOSITORY_VISIBILITY` / `PREFLIGHT_VISIBILITY`. When unset, unconditional role violations fail closed (`error`) while public-only platform-label checks report `warning`.
- `policy-ratchets`: resolves the default comparison base (`origin/HEAD`, `origin/main`, `origin/master`, `main`, `master`, `HEAD`) when `--base` is omitted (`preflight.provider.v1` does not expand a base-ref token). For stacked branches targeting a non-default base, pass `--base <ref>` directly to `provider.mjs` or `--base-ref <ref>` to [`check-policy-ratchets.mjs`](../policy-ratchets/check-policy-ratchets.mjs).
- `naming-lint`: runs [`naming-lint.mjs`](../github-actions-conventions/naming-lint.mjs) in `enforcing` mode, resolving `owner/name` from `PREFLIGHT_REPOSITORY` or `git remote get-url origin` for repo-scoped exemptions and filtering diagnostics to changed workflow, action, and YAML files (or all findings when `.github/naming-lint.json` changes).
- `managed-files-guard`: resolves target ownership from `PREFLIGHT_REPOSITORY` or `git remote get-url origin` against the zero-dependency [`distribution/dest-paths.json`](../../distribution/dest-paths.json) index; blocks hand-edits to sync-managed paths, unmanaged `.github/ISSUE_TEMPLATE/*` forms, and broken `melodic-software/standards` links in `automation.json` / `docs/conventions/source-control.yaml`, and cleanly no-ops (0 findings) in `melodic-software/standards` itself, unlisted repositories, or environments without a sync manifest.
- `merge-risk`: advisory-only (`info`/`warning`, never blocks) upfront preview of `HOLD_PATH_FLOOR`, `escalateOn` (`security-path`, `billing`), and `blastRadius` (`irreversible-live-prod`, `trust-root-control-plane`) rules. Probes `PREFLIGHT_CI_WORKFLOWS_DIR`, `CI_WORKFLOWS_DIR`, or a sibling `melodic-software/ci-workflows` checkout so patterns stay single-sourced with zero duplication; skips cleanly with an `info` diagnostic when `ci-workflows` is not cloned locally.
- `glossary-policy`: validates `GLOSSARY.md`, `GLOSSARY-MAP.md`, and configured `additionalGlossaryPaths` against [`components/glossary-policy/policy.json`](../glossary-policy/policy.json) plus optional `docs/conventions/domain-driven-design.yaml` and `.github/glossary-policy.json` overrides, scoping findings to changed glossaries and linked Markdown files (or repo-wide on map/config changes).
- `exec-bit`: checks both tracked git index mode (`100644` vs `100755`) and untracked POSIX executable bits on files starting with `#!`, respecting `checks.runChecks.execBit` in `automation.json`.
- `pre-commit-content`: delegates directly to `components/lefthook/guardrails/pre-commit-content.sh --worktree` and `pre-push-content.sh` (zero duplicated regexes) so secrets and machine-specific paths are caught in both uncommitted edits and committed branch diffs.
- `comment-lint`: delegates to `comment-settings.sh`, `comment-lint.sh --worktree`, `comment-lint-ci.sh`, and `comment-hygiene.mjs`. Comment-policy linting respects `checks.runChecks.commentLint` (degrading to a non-blocking `warning` when `python3`/`pygments` is absent locally), while hygiene marker scanning is controlled independently by `checks.runChecks.commentHygiene` and `commentHygieneExclude` and still reports blocking errors even when `commentLint` is off.
- `lychee-offline` and `ty`: respect `automation.json` (`checks.runChecks.*`, `checks.languages`, `checks.staticAnalysis.tools.ty.exclude`, `checks.runChecks.lycheeOfflineExclude`) layered over [`check-defaults.json`](../check-defaults/check-defaults.json), and degrade to a non-blocking `warning` when `lychee` or `ty` is not installed on `PATH`.

## Validation

```sh
npm run test:preflight-providers
```
