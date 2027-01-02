# Melodic Software standards

The normative source of shared repository-quality policy and engineering
conventions. Change shared standards here; consuming repositories receive the
result through native references/packages, run-time reads of this repository,
or reviewed synchronization pull requests. A downstream repository owns only its
product behavior, project scope, and explicit local exceptions.

Repository terms are defined in [GLOSSARY.md](GLOSSARY.md).

## Ownership boundaries

- This repository owns lint, hygiene, analyzer, text, runtime-pin,
  hook-adapter, and review policy as **org policy choices** binding Melodic
  Software repositories, plus shared git hooks and scripts that work without an
  agent tool (such as `components/lefthook/` and `components/worktree-reap/`).
- [`melodic-software/ci-workflows`](https://github.com/melodic-software/ci-workflows)
  owns reusable GitHub Actions execution.
- The relevant `github-iac` repository owns organization/repository governance
  expressible as infrastructure as code.
- Consumers compose these capabilities and own repository-specific behavior.

How other repositories use what an owner holds, and which files may be copied:
[ADR 0012](docs/adr/0012-keep-shared-code-in-one-home-and-reference-it-at-a-recorded-commit.md).

## Repository shape

Root tool configs exist once here; CI and lefthook remotes read them from this
repository at run time rather than syncing copies (each component README names
its readers). `lefthook.yml` is the exception: Lefthook reads it only from the
repository itself, so the sync copies it. `biome.jsonc` and
`.lefthook/repository.yml` are repository-local adapters for `standards`
itself, not duplicated policy sources.

Component admission, update, and retirement follow
[`docs/component-lifecycle.md`](docs/component-lifecycle.md). Managed files are
read-only downstream; reusable changes flow upstream first.

## Validation

`.npmrc` sets `ignore-scripts=true`, so bootstrap Node dependency roots and
Lefthook hooks with `npm run install:deps && npm run prepare`.

Run checks via [`package.json`](package.json) scripts,
[`automation.json`](automation.json), and `harness/shell/run-tests.sh`. Shell
tests skip locally when their tool is missing; CI installs every tool first, and
`CI=true` fails `run-tests.sh` on any skip.

### CI posture

This repository is public, so `pr-require-checks.yml` runs on GitHub-hosted
runners (`melodic-software/github-iac`
[ADR 0025](https://github.com/melodic-software/github-iac/blob/main/docs/adr/0025-spend-nothing-on-github-beyond-plan-with-bounded-overflow.md))
and aggregates into the required `CI Status` check
([ADR 0023](https://github.com/melodic-software/github-iac/blob/main/docs/adr/0023-require-only-ci-status-and-pr-check-contract-never-an-ai-review.md)).

- **Check Callers ([`check-callers.ts`](.github/capabilities/ci-tools/check-callers.ts)):**
  PRs changing rules or defaults read live from `main` replay against public
  callers of `run-checks.yml` and fail on new blocking findings. Private
  repositories are excluded because the log is public. Before a stricter rule
  merges, run it on them by hand; take the list from
  `gh repo list melodic-software --no-archived --visibility private --limit 1000`.
- **Caller tests ([`check-caller-tests.ts`](.github/capabilities/ci-tools/check-caller-tests.ts)):**
  PRs changing `components/`, `distribution/`, or `harness/` fail if a
  `ci-workflows` test that passes on base regresses.
- **Contract versions ([`check-contract-versions.ts`](.github/capabilities/ci-tools/check-contract-versions.ts)):**
  PRs changing `policy.json`, the pull request template or the
  `preflight-providers` manifest that leads to them run `PR Check Contract`
  in both versions in use: the one that the synced caller names, which
  [every repository follows](docs/adr/0014-pin-actions-of-other-publishers-to-a-commit-and-let-our-own-follow-v1.md),
  and `main` of `ci-workflows`, which comes next. A finished text in the new
  form and one in the form before this change must pass, and the untouched
  template must fail, both before and after the template syncs.
- **Scheduled maintenance:** Workflows fail on drift without filing issues
  except the allowlist enforced by
  [`harness/contracts/check-repo-contracts.mjs`](harness/contracts/check-repo-contracts.mjs)
  (thresholds and private-repo redaction rules for the fleet and
  scheduled-workflow audits live under `.github/capabilities/`; the remaining
  allowlisted workflows define their issue behavior in the workflow or script
  they call).
- **Links:** CI link checks are offline-only (`lychee.toml`).
