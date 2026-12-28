# Pin third-party actions in YAML, lock onboarded step actions, and float own reusable workflows

Workflow YAML requires commit SHAs only for third-party actions. First-party and official-vendor step actions (authoritative pinning list: [`.github/zizmor.yaml`](../../.github/zizmor.yaml) `unpinned-uses`) keep readable refs in YAML while [`.github/workflows/actions.lock`](https://docs.github.com/en/actions/concepts/security/workflow-dependency-lockfiles) pins runtime commits in onboarded workflows. Outside onboarded workflows, trusted step actions float; a major tag moving between runs is an accepted risk for trusted publishers. Reusable workflow calls to `ci-workflows` float because `actions.lock` covers only step actions and `ci-workflows` churn makes job-level SHA pins impractical despite GitHub advice. They may use `@main` or [`@v1`](https://github.com/melodic-software/ci-workflows/blob/main/docs/adr/0009-canary-shared-workflows-here-and-promote-a-v1-tag.md), the tag that moves only after a canary run passes. Callers stay on `@main` until every check that reads their ref accepts `@v1`.

## Considered options

- **Inline SHAs for own actions.** Earlier approach; rapid churn required daily repin PRs and dedicated App tokens.
- **Pin official vendors by SHA in YAML.** Adds pin churn for trusted publishers already locked by `actions.lock`.
- **Exact patch tags for vendors.** `actions.lock` already pins runtime commits, so patch tags add YAML churn without added protection.
- **Move every caller to `@v1` at once.** The token broker and the review proof still refuse that ref, so agent lanes and merges would stop.
- **Refuse `@main` now that `@v1` exists.** Every current caller would fail.
- **Allow `@v1` for step actions too.** `actions.lock` already pins them, and a second ref would add a second lock entry.

## Consequences

- `ci-workflows` merges reach callers at `@main` immediately, making its PR checks the gate, and callers at `@v1` only after the canary passes; locked step actions move only via pull request (relock, standards sync, or Dependabot).
- `ci-workflows` itself is the exception: `github-iac` requires commit SHAs for every action it runs, vendors included.
