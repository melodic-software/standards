# Melodic Software standards

The normative source of shared repository-quality policy and engineering
conventions. Change shared standards here; consuming repositories receive the
result through native references/packages, run-time reads of this repository,
or reviewed synchronization pull requests. A downstream repository owns only its product behavior, project
scope, and explicit local exceptions.

Repository terms are defined in [GLOSSARY.md](GLOSSARY.md).

## Ownership boundaries

- This repository owns lint, hygiene, analyzer, text, runtime-pin,
  hook-adapter, and review policy as **org policy choices**: rules binding
  Melodic Software repositories, which it would be wrong to impose on a
  repository we do not control. It also owns the shared git hooks and scripts
  that must work without an agent tool, such as `components/lefthook/` and
  `components/worktree-reap/`.
- [`melodic-software/claude-code-plugins`](https://github.com/melodic-software/claude-code-plugins)
  owns **Claude Code plugins any organization could adopt unchanged**, whose
  defaults yield to that consumer's own declared policy where one exists. They
  ship by marketplace version bump, not by sync PR.
- [`melodic-software/ci-workflows`](https://github.com/melodic-software/ci-workflows)
  owns reusable GitHub Actions execution.
- the relevant `github-iac` repository owns organization/repository governance
  expressible as infrastructure as code.
- consumers compose these capabilities and own repository-specific behavior.

How other repositories use what an owner holds, and which files may be copied:
[ADR 0012](docs/adr/0012-keep-shared-code-in-one-home-and-reference-it-at-a-recorded-commit.md).

## Repository shape

- `components/<capability>/`: one cohesive source slice per independently
  adoptable capability: documentation, contract tests, fixtures, and any
  package metadata live with the policy they prove.
- root tool configs: canonical files for tools that require or naturally
  discover a repository-root path. They exist exactly once; the corresponding
  component slice documents and tests them. CI and the lefthook remotes read
  the lint configs from this repository at run time instead of a synced copy;
  each component README names its readers.
- `standards/`: reasoning-only engineering, review, and process standards
  that cannot be reduced honestly to deterministic tooling.
- `distribution/`: the sync of the files that
  [ADR 0012](docs/adr/0012-keep-shared-code-in-one-home-and-reference-it-at-a-recorded-commit.md)
  lets us copy, and of older copies that still have to move.
- `harness/`: shared infrastructure for component contract tests.
- `docs/adr/`: durable, repository-specific architecture decisions.

`biome.jsonc` and `lefthook.yml` are genuine standards-repository adapters:
they add this repository's scope/composition while referencing component
policy. They are not duplicated policy sources.

## Component model

A component is the smallest capability with one normative owner and one update
lifecycle. Admission, update, and retirement evidence follow
[`docs/component-lifecycle.md`](docs/component-lifecycle.md).

[ADR 0012](docs/adr/0012-keep-shared-code-in-one-home-and-reference-it-at-a-recorded-commit.md)
gives the order of delivery choices. Managed files are read-only downstream;
reusable changes flow upstream first.

## Validation

Install all pinned Node dependency roots and Lefthook git hooks (`.npmrc` sets
`ignore-scripts=true`):

```bash
npm run install:deps && npm run prepare
```

Run repo contract checks, policy suites, and shell tests via [`package.json`](package.json) scripts and `harness/shell/run-tests.sh`:

```bash
npm run test:repo-contracts && npm run lint:repo-contracts
npm run lint:md && npm run lint:hooks && npm run lint:policy-ratchets
bash harness/shell/run-tests.sh
```

Shell tests skip locally when their tool is not installed. CI installs every tool first, and with `CI=true` `run-tests.sh` fails on any skip. `lint:policy-ratchets` fails on a test file that no workflow runs.

### CI posture

This repository is public, so `pr-require-checks.yml` jobs run on GitHub-hosted runners, which are free for it (`melodic-software/github-iac` [ADR 0025](https://github.com/melodic-software/github-iac/blob/main/docs/adr/0025-spend-nothing-on-github-beyond-plan-with-bounded-overflow.md)). They aggregate into the required `CI Status` check ([ADR 0023](https://github.com/melodic-software/github-iac/blob/main/docs/adr/0023-require-only-ci-status-and-pr-check-contract-never-an-ai-review.md)).

The shared checks read the policy ratchets, the static-analysis rules (`biome`, `ruff`, `golangci`, `ast-grep`, `ty`, `hadolint`, `yamllint`) and the workflow policies (`naming-lint`, `runner-policy`, `concurrency-policy`) live from `main`. A pull request that changes them, or the default mode of those static-analysis tools in [`check-defaults.json`](components/check-defaults/check-defaults.json), runs [`check-callers.ts`](.github/capabilities/ci-tools/check-callers.ts) in the job Check Callers. It clones each public repository that calls `run-checks.yml` and fails when one gets more blocking findings than with the base rules. No other check is compared. A tool that runs in mode `auto` shows no old findings, and neither does a [ratchet rule](components/policy-ratchets/README.md) that blocks only what a change adds, such as `max-if-operators` or `no-suppression-growth`. The log is public, so private repositories are not read.

A pull request that changes `components/`, `distribution/` or `harness/` also runs the tests of `ci-workflows` that read this repository ([`check-caller-tests.ts`](.github/capabilities/ci-tools/check-caller-tests.ts)). It fails when one of them passes with the base and fails with the change.

Scheduled maintenance workflows fail on drift without opening issues, with these exceptions:

- `maintenance-audit-fleet.yml` opens one issue per repository that fails its zizmor, action-pin ([fleet sweep](components/zizmor/README.md#fleet-sweep)) or [Dependabot policy](components/dependabot-policy/README.md) check. The findings of a private repository stand only in its own issue; the public log shows counts.
- `maintenance-audit-scheduled-workflows.yml` keeps one issue in this repository. The issue lists each scheduled workflow in a public repository that has not succeeded, or has not started, for two cycles and at least 24 hours. A private repository gets its own issue as soon as the newest scheduled run of a workflow has failed, or its newest two were cancelled, which is how GitHub usually reports a timeout; the public log shows only counts for private repositories. Both issues also list a follow-up workflow (`workflow_run`) when at least 3, and at least 20%, of its newest 100 finished runs from the last 7 days failed; cancelled and skipped runs do not count. They list a Dependabot update job when its newest two runs failed. When the audit opens or reopens an issue, it assigns it to `ISSUE_ASSIGNEE`, which the workflow sets. The daily rewrite does not change the assignees. Each issue closes once every workflow in it has recovered. The run fails when a listed repository could not be read. Private repositories are read with the App `melodic-standards-sync`, which needs the `actions: read` permission.
- `maintenance-bump-pinned-versions.yml` calls the shared workflow of `ci-workflows`, which keeps an issue for a bump that fails.
- `maintenance-file-recurring-issues.yml` calls the shared workflow of `ci-workflows` once a week. It keeps one issue that lists the ShellCheck and zizmor suppressions that hide no finding, and closes it when none is left. It also files an issue for each due row of `.github/recurring-schedule.json`.
- `maintenance-sync-standards.yml` opens one issue for each public repository that the [nightly sync skips](distribution/README.md#when-a-repository-is-synced), and closes it once the sync pull request there passes.

[`harness/contracts/check-repo-contracts.mjs`](harness/contracts/check-repo-contracts.mjs) enforces this boundary mechanically. Link checks in CI are offline-only (`lychee.toml`).
