# Pin third-party actions in YAML, lock onboarded step actions, and float own reusable workflows

Workflow YAML requires commit SHAs only for third-party actions. [Trusted step actions](../../.github/zizmor.yaml) keep readable refs in YAML (`@main` for `ci-workflows`, major tags for official vendors), while [`actions.lock`](https://docs.github.com/en/actions/concepts/security/workflow-dependency-lockfiles) pins their commits in onboarded workflows. The lockfile excludes reusable workflows, and frequent changes to `ci-workflows` make job-level SHA pins impractical. Callers use [`@v1`](https://github.com/melodic-software/ci-workflows/blob/main/docs/adr/0009-canary-shared-workflows-here-and-promote-a-v1-tag.md) so a change reaches them only after a trusted canary run passes.

## Considered options

- **Inline SHAs for own actions.** Rapid churn required daily repin PRs and dedicated App tokens.
- **Pin official vendors by SHA in YAML.** Adds pin churn for trusted publishers already locked by `actions.lock`.
- **Exact patch tags for vendors.** `actions.lock` already pins runtime commits, so patch tags add YAML churn without added protection.
- **Keep callers on `@main`.** A broken merge could reach every caller before the canary catches it.
- **Reject `@main` immediately.** Existing callers would fail before their sync pull requests merge.
- **Allow `@v1` for step actions too.** `actions.lock` already pins them, and a second ref would add a second lock entry.

## Consequences

- Policy accepts both `@main` and `@v1` for reusable workflows during rollout.
- Locked step actions move only via pull request (relock, standards sync or Dependabot). Outside onboarded workflows, trusted step actions can change between runs.
- In `ci-workflows` itself, `github-iac` requires commit SHAs for every action, vendors included.
