# Pin third-party actions in YAML, lock onboarded step actions, and float own reusable workflows

Workflow YAML requires commit SHAs only for third-party actions. [Trusted step actions](../../.github/zizmor.yaml) keep readable refs (`@main` for `ci-workflows`, major tags for official vendors) while [`actions.lock`](https://docs.github.com/en/actions/concepts/security/workflow-dependency-lockfiles) pins their commits in onboarded workflows. The lockfile excludes reusable workflows, and frequent `ci-workflows` changes make job-level SHA pins impractical; callers use [`@v1`](https://github.com/melodic-software/ci-workflows/blob/main/docs/adr/0009-canary-shared-workflows-here-and-promote-a-v1-tag.md) so changes reach them only after a canary passes.

## Considered options

- **Inline SHAs for own actions:** rapid churn required daily repin PRs and dedicated App tokens.
- **Pin official vendors by SHA in YAML:** adds pin churn for trusted publishers already locked by `actions.lock`.
- **Exact patch tags for vendors:** `actions.lock` already pins runtime commits without YAML churn.
- **Keep callers on `@main`:** a broken merge reaches every caller before the canary catches it.
- **Allow `@v1` for step actions:** `actions.lock` already pins them; another ref duplicates lock entries.

## Consequences

- `require-sha-pins` and `runner-policy` allow only `@v1` (or approved SHAs) for `ci-workflows` reusables and `@main` for step actions.
- Locked step actions move only via PR (relock, standards sync, or Dependabot); outside onboarded workflows, trusted step actions can move between runs.
- In `ci-workflows`, `github-iac` requires commit SHAs for every action, vendors included.

## Confirmation

Enforced by [`.github/zizmor.yaml`](../../.github/zizmor.yaml) and [`components/runner-policy/runner-policy-reusable-pins.test.mjs`](../../components/runner-policy/runner-policy-reusable-pins.test.mjs).
