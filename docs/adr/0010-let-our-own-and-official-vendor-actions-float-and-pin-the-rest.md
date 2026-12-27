# Pin third-party actions in YAML, lock trusted step actions, and float own reusable workflows

Workflow YAML requires commit SHAs only for third-party actions, preserving defense in depth and Dependabot cooldowns everywhere. In workflows onboarded to [`.github/workflows/actions.lock`](https://docs.github.com/en/actions/concepts/security/workflow-dependency-lockfiles), first-party and official-vendor step actions (listed in [`.github/zizmor.yaml`](../../.github/zizmor.yaml) and [`components/dependabot-policy/policy.json`](../../components/dependabot-policy/policy.json)) keep readable refs in YAML while the lockfile pins runtime commits. Cross-repository reusable workflow calls to `ci-workflows` float at `@main` because `actions.lock` covers only step actions and `ci-workflows` churn makes job-level SHA pins impractical despite GitHub advice, making a bad merge reaching callers an accepted risk.

## Considered options

- **Inline commit SHAs for own actions.** Earlier approach; rapid churn required daily repin pull requests and dedicated App tokens.
- **Exact patch tags for vendors.** Forces Dependabot pull requests for patch releases that locked major tags already absorb.
- **Canary-promoted tag for reusable workflows.** Reduces blast radius per [GitHub guidance](https://github.com/github/github-well-architected/blob/main/content/library/collaboration/recommendations/scaling-actions-reusability.md); tracked as a follow-up, not yet enforced.

## Consequences

- `ci-workflows` merges reach reusable-workflow callers immediately, making its pull-request checks the gate; locked step actions move only through a pull request (relock, standards sync, or Dependabot).
- `ci-workflows` itself is the exception: `github-iac` enforces commit SHAs for all actions it runs, vendors included, because every consumer's CI runs its code.
