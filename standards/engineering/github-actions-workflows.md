# GitHub Actions workflow authoring

Organization-wide conventions for authoring GitHub Actions workflows that tooling alone does not decide: runner selection, workflow dependency lockfiles, same-repository references, native step parallelism, and artifact/cache handling. Rules that an executable component already enforces are cited under [Mechanically enforced policy](#mechanically-enforced-policy), not restated here.

## Runner selection

A job names a role, never a machine — except for the public-repository exceptions listed below. The text is the same in public and private repositories:

```yaml
runs-on: ${{ vars.RUNNER_ROLE_LIGHT || 'ubuntu-slim' }}
timeout-minutes: 5
```

- **Pick the role by the work:** `LIGHT`, `BUILD`, `AGENT`, `HOSTED_LIGHT` or `HOSTED_BUILD`. The [role table](https://github.com/melodic-software/ci-workflows/blob/main/docs/automation-policy.md#4-kill-switches-runners-and-secrets) says what each one may do. `AGENT` may hold the rotatable `modelCredentials` group only (eligible for SOC 2 Type 2 ephemeral-VM spillover); every other credential uses a `HOSTED_` role.
- **The machine behind a role** is one organization variable per role, set in `melodic-software/github-iac`. Only private repositories can read it. Public repositories and pull requests from forks use the fallback, which is free for public repositories.
- **Callers of a shared workflow pass no runner.** Each job in the shared workflow already names its role. Only `run-checks.yml` takes an optional `runner-role`, because its size depends on the repository.
- **Platform checks and arm64 queue relief** in public repositories may name `ubuntu-24.04-arm`, `windows-2025` or `macos-26`. A non-platform CI job in a public repository qualifies for `ubuntu-24.04-arm` only when all of its tools ship native arm64 builds, it requires no x64 coverage, and it uses no credentials beyond read-only `github.token` (avoiding `ubuntu-24.04` x64 queue spikes). Private repositories may not use machine labels.

`check-runner-roles` enforces this in every repository's Core Checks. For machine sizes and retiring labels, see the [GitHub-hosted runners reference](https://docs.github.com/en/actions/reference/runners/github-hosted-runners).

## Workflow dependency lockfile (`.github/workflows/actions.lock`)

Use GitHub's native workflow dependency lockfile (`.github/workflows/actions.lock`, [workflow dependency lockfiles](https://docs.github.com/en/actions/concepts/security/workflow-dependency-lockfiles)) to bind step-level action references to full commit SHAs while keeping readable major vendor tags in workflow YAML:

- **Generate and update with `--no-narrow`.** Run `gh actions-lock --no-narrow --no-interactive` (enforced by `components/literal-ban-policy/policy.json` `actions-lock-narrow`) and never edit `.github/workflows/actions.lock` by hand.
- **Verify lockfile freshness in CI.** Fully onboarded repositories verify the lockfile with `gh actions-lock --verify`; partially onboarded repositories pass `gh actions-lock --verify --no-onboard`.
- **Pin only third-party actions by commit.** In workflow YAML, `require-sha-pins` asks for a full commit SHA on a third-party action. An action of an official vendor uses that vendor's major tag. [ADR 0010](https://github.com/melodic-software/standards/blob/main/docs/adr/0010-let-our-own-and-official-vendor-actions-float-and-pin-the-rest.md) gives the reason and the one repository that pins everything; [`.github/zizmor.yaml`](https://github.com/melodic-software/standards/blob/main/.github/zizmor.yaml) (`unpinned-uses`) is the authoritative list of trusted vendors.
- **Respect the lockfile's scope boundary.** `actions.lock` pins step-level `uses:` references (including transitive composite actions), not cross-repository reusable workflow calls (`jobs.<job_id>.uses`). Onboarding a workflow calling first-party step-level composite actions at `@main` freezes those step refs in `actions.lock`. The standards sync (`melodic-software/ci-workflows/.github/workflows/sync-standards.yml`) advances that entry to the current `ci-workflows` `main` in each target repository's sync pull request. Step actions therefore lag behind `ci-workflows` `main` until the repository's next sync pull request merges, while reusable workflow calls follow `main` at once ([When a repository is synced](https://github.com/melodic-software/standards/blob/main/distribution/README.md#when-a-repository-is-synced)).
- **Known `gh actions-lock` caveats.** `gh actions-lock` ignores `.github/dependabot.yml` `cooldown.exclude` filters and emits `local-action` warnings for runtime-staged checkout paths such as `./.base/*`.
- **A credential action belongs in a `HOSTED_` job (except `AGENT` with `modelCredentials` only).** The lockfile pins its commit; [Runner selection](#runner-selection) and [`runner-roles.json`](https://github.com/melodic-software/standards/blob/main/components/runner-roles/runner-roles.json) decide where it runs. No repository file grants a wider exception.

## Reusable-workflow calls and thin callers

Cross-repository reusable workflow calls (`jobs.<job_id>.uses`) do not create step-level lockfile entries in `.github/workflows/actions.lock` (their workflow entry stays `[]`), eliminating fleet-wide relock churn when `ci-workflows` advances:

- **`@main` today, `@v1` next:** `require-sha-pins` and `runner-policy` accept both refs on a reusable workflow of `ci-workflows`, and no other tag or branch. `@v1` moves only after a canary run passes; a merge reaches a caller at `@main` on its next run. Keep calling at `@main` until the consequences of [`ci-workflows` ADR 0009](https://github.com/melodic-software/ci-workflows/blob/main/docs/adr/0009-canary-shared-workflows-here-and-promote-a-v1-tag.md) are done: until then the token broker refuses a lane called at `@v1`, and a review called at `@v1` does not count. [ADR 0010](https://github.com/melodic-software/standards/blob/main/docs/adr/0010-let-our-own-and-official-vendor-actions-float-and-pin-the-rest.md) gives the reason.
- **Actions stay at `@main`:** `@v1` is for reusable workflows only. `require-sha-pins` reports a `ci-workflows` action at any tag, because `actions.lock` pins its commit.
- **Reusable wrappers:** Prefer calling `ci-workflows`'s `workflow_call` wrappers (`pr-check-contract-reusable.yml`, `pr-review-resolve-trigger.yml`, `pr-require-checks-report-status.yml`) at job level over step-level composite action calls, while preserving every required `pull_request` activity type (`opened`, `synchronize`, `reopened`, `ready_for_review`, `edited`, `labeled`, `unlabeled`) on thin callers.
- **Self-relock for `standards`:** Because `melodic-software/standards` is the sync source rather than a sync target, `.github/workflows/maintenance-repin-actions-lock.yml` runs weekly on Mondays UTC with `advance-own: true` so `standards/.github/workflows/actions.lock` never freezes stale.

## Same-repository references (`uses: $/...`)

Prefer GitHub's self-repository `$/` syntax over workspace-relative `./` whenever a workflow calls an action or reusable workflow from the same repository at the running commit:

- Use `uses: $/.github/actions/<action>` for same-repository composite actions and `uses: $/.github/workflows/<file>.yml` for repository-local reusable workflows. `$/` loads directly from the running commit without a preceding `actions/checkout` step and prevents ref drift.
- Keep `./.github/actions/...` (or `./.base/...`) **only** when a job intentionally checks out a different commit (such as `$MERGE_SHA^1` or a release tip SHA) or invokes a runtime-staged directory not present at the workflow's own commit.

## Native parallel steps (`parallel:`)

Use GitHub Actions' native `parallel:` step blocks to run independent, non-mutating steps concurrently inside one job (for example read-only linters, independent unit tests, or independent self-checks) without paying extra runner startup and checkout overhead:

- Keep steps sequential when they mutate shared workspace state, install overlapping toolchains on shared paths, or depend on outputs produced by an earlier step in the same group.
- Policy and naming gates inspect nested `parallel:` blocks recursively ([`runner-policy` README](https://github.com/melodic-software/standards/blob/main/components/runner-policy/README.md), [`github-actions-conventions` README](https://github.com/melodic-software/standards/blob/main/components/github-actions-conventions/README.md)).

## Artifacts and caching

- **Explicit `cache-mode`.** Set `cache-mode: none` on jobs that never touch the Actions cache and `cache-mode: read` on read-only restore jobs ([`cache-mode` workflow syntax reference](https://docs.github.com/en/actions/reference/workflows-and-actions/workflow-syntax#cache-mode)).
- **Architecture-scoped custom cache keys.** Include `${{ runner.arch }}` in custom `actions/cache` and `actions/cache/restore` `with.key` values so x64 and ARM64 jobs never collide (enforced by `naming-lint` `cache-key-missing-arch`).
- **A `schedule:` instead of `push:` on Merge-Queue-enabled `pr-require-checks.yml`.** When `pr-require-checks.yml` declares `merge_group`, omit `push:` to avoid redundant post-merge runs and cache churn (enforced by `naming-lint` `merge-group-push-duplicate`), and declare `schedule` with a valid 5-field `cron` (for example weekly), so that `main` still gets periodic runs (enforced by `merge-group-missing-schedule`). `workflow_dispatch` may stand beside the cron, but it does not replace it, because it runs only when someone starts it. Workflows that already run on `push:` to the default branch without `merge_group` do not require `schedule:`.
- **Non-archived single-file reports (`archive: false`).** Set `archive: false` on `actions/upload-artifact@v7` for single-file, human-read artifacts so reviewers download the file directly without unzipping an archive.
- **Name the file on disk before upload when `archive: false` is set.** With `archive: false`, `actions/upload-artifact@v7` ignores `name:` and uploads under the on-disk basename. Write the file to a basename matching `.github/artifact-retention.json` before invoking `upload-artifact@v7`.

## Mechanically enforced policy

These components own the enforceable rules for workflows; cite them rather than duplicating their rules:

| Concern | Owner |
| --- | --- |
| The runner role of every job (`check-runner-roles`) | [`ci-workflows` automation policy](https://github.com/melodic-software/ci-workflows/blob/main/docs/automation-policy.md#4-kill-switches-runners-and-secrets) |
| Canonical runner role defaults and spillover eligibility (`runner-roles.json`) | [`components/runner-roles/README.md`](https://github.com/melodic-software/standards/blob/main/components/runner-roles/README.md) |
| CI budget failover ladder (`runner-tiers.json`) | `melodic-software/github-iac` `config/ci-budget/runner-tiers.json` (org policy SSOT); schema and reconciler in [`ci-workflows` `reconcile-ci-budget-failover`](https://github.com/melodic-software/ci-workflows/blob/main/.github/actions/reconcile-ci-budget-failover/runner-tiers.schema.json) |
| Reusable workflow and shared action contracts, and `pin-provenance-drift` | [`components/runner-policy/README.md`](https://github.com/melodic-software/standards/blob/main/components/runner-policy/README.md) |
| Workflow security audit (`unpinned-uses`, `dependabot-cooldown`, `actions.lock` and `parallel:` awareness) | [`components/zizmor/README.md`](https://github.com/melodic-software/standards/blob/main/components/zizmor/README.md) |
| Workflow syntax and fleet runner-label lint (`kjanat/actionlint` supporting `$/` and `parallel:`) | [`components/actionlint/README.md`](https://github.com/melodic-software/standards/blob/main/components/actionlint/README.md) |
| Workflow, job, step, and composite-action naming plus `merge-group-push-duplicate`, `merge-group-missing-schedule` and `cache-key-missing-arch` guardrails (`naming-lint`) | [`components/github-actions-conventions/README.md`](https://github.com/melodic-software/standards/blob/main/components/github-actions-conventions/README.md) |
| Dependabot schedule, cooldown, grouping, and auto-merge tiers | [`components/dependabot-policy/README.md`](https://github.com/melodic-software/standards/blob/main/components/dependabot-policy/README.md) |
| Pull-request workflow concurrency blocks | [`components/concurrency-policy/README.md`](https://github.com/melodic-software/standards/blob/main/components/concurrency-policy/README.md) |
| Inline `run:` script line budget (`checks.ratchets.maxInlineRunLines` / `max-inline-run-lines`) | [`components/policy-ratchets/README.md`](https://github.com/melodic-software/standards/blob/main/components/policy-ratchets/README.md) |
| Workflow file size (`max-workflow-lines`) and instruction context budgets (`context-budget`) | [`components/policy-ratchets/README.md`](https://github.com/melodic-software/standards/blob/main/components/policy-ratchets/README.md) |
| Literal-ban operational rules (switches, vendor-leaked org vars, legacy aliases, `sleep`, `actions/cache`, `gh label create`, raw `--force`, floating `*-latest`) | [`components/literal-ban-policy/README.md`](https://github.com/melodic-software/standards/blob/main/components/literal-ban-policy/README.md) |
| Dependency vulnerability scanning (`osv-scanner` via `pr-scan-dependencies.yml`) | [`standards/engineering/container-supply-chain.md`](https://github.com/melodic-software/standards/blob/main/standards/engineering/container-supply-chain.md) |
