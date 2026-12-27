# Pin third-party actions in YAML, lock onboarded step actions, and float own reusable workflows

Workflow YAML requires commit SHAs only for third-party actions. First-party and official-vendor step actions (authoritative pinning list: [`.github/zizmor.yaml`](../../.github/zizmor.yaml) `unpinned-uses`) keep readable refs in YAML while [`.github/workflows/actions.lock`](https://docs.github.com/en/actions/concepts/security/workflow-dependency-lockfiles) pins runtime commits in onboarded workflows. Outside onboarded workflows, trusted step actions float; a major tag moving between runs is an accepted risk for trusted publishers. Reusable workflow calls to `ci-workflows` float at `@main` because `actions.lock` covers only step actions and `ci-workflows` churn makes job-level SHA pins impractical despite GitHub advice—an accepted blast-radius risk.

## Considered options

- **Inline SHAs for own actions.** Earlier approach; rapid churn required daily repin PRs and dedicated App tokens.
- **Pin official vendors by SHA in YAML.** Adds pin churn for trusted publishers already locked by `actions.lock`.
- **Exact patch tags for vendors.** `actions.lock` already pins runtime commits, so patch tags add YAML churn without added protection.
- **Canary tag for reusable workflows.** Reduces blast radius per [GitHub guidance](https://github.com/github/github-well-architected/blob/main/content/library/collaboration/recommendations/scaling-actions-reusability.md); tracked as a follow-up.

## Consequences

- `ci-workflows` merges reach reusable-workflow callers immediately, making its PR checks the gate; locked step actions move only via pull request (relock, standards sync, or Dependabot).
- `ci-workflows` itself is the exception: `github-iac` requires commit SHAs for every action it runs, vendors included.
