# PR review callers

Sync-managed thin callers for automated pull-request review lanes targeting `melodic-software/ci-workflows`'s `verify-trigger.yml`, `pr-review-resolve-trigger.yml`, `review-pull-request.yml`, and (for the version-bump variant) `pr-automerge-version-bump.yml`.

## Ownership and delivery

Three files rendered from `renderPrReview` in [`distribution/render-workflow-callers.mjs`](../../distribution/render-workflow-callers.mjs) (verified in CI by `npm run lint:workflow-callers`):

| Manifest component | Source | Merges version bumps of |
| --- | --- | --- |
| `pr-review-caller` | `components/pr-review/on-pull-request-review.yml` | none |
| `pr-review-version-bump-caller` | `components/pr-review/on-pull-request-review-version-bump.yml` | `melodic-ai` |
| *(repo-local)* | `.github/workflows/on-pull-request-review.yml` | `melodic-standards-sync` |

- Every file lands at `.github/workflows/on-pull-request-review.yml`. A destination has one owner, so targets of the version-bump variant map it there via `dest-overrides`.
- The version-bump variant is separate because it grants `contents: write`. Give it only to a repository that receives version-bump pull requests.
- The `locally-owned` entries for `pr-review-caller` in [`distribution/sync-manifest.yml`](../../distribution/sync-manifest.yml) name the repositories that opt out, each with its `reason`.

## Contract

- Triggers on `workflow_run` (`workflows: [PR Require Checks]`, `branches-ignore: ['gh-readonly-queue/**']`, `types: [completed]`). The [branch filter](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows#limiting-your-workflow-to-run-based-on-branches) keeps `main` eligible so pull requests from a fork's `main` branch can trigger review. The resolver filters out non-PR completions.
- Also triggers on `pull_request` (`unlabeled`, so removing an exclusion label can trigger review, and `ready_for_review`, so marking a draft ready starts review once checks have passed) and on `workflow_dispatch` (`pr-number` required, `head-sha` optional defaulting to `""`, `stage` choice defaulting to `all`).
- The job `resolve-review-trigger` filters `pull_request` events to `ready_for_review` or removing `needs-human`/`do-not-merge` (so removing non-hold labels skips without starting a runner), and calls [`pr-review-resolve-trigger.yml`](https://github.com/melodic-software/ci-workflows/blob/main/.github/workflows/pr-review-resolve-trigger.yml) with `require-checks-for-ready: "true"`. That workflow tests both lane switches and has three jobs: one for `pull_request` (`unlabeled`, `ready_for_review`) and verified `workflow_dispatch`, one for non-Dependabot `workflow_run` completions where `event == 'pull_request'` and `conclusion == 'success'`, and one for Dependabot updates. Both `workflow_run` jobs and the `ready_for_review` gate read workflow runs (`actions: read`) to require passing `PR Require Checks` and deduplicate already-reviewed head SHAs. Non-PR or failing `workflow_run` completions skip all three jobs without starting a runner.
- Keeps job-level concurrency on `review-pull-request` after trigger filtering so unrelated events never cancel active reviews.
- Passes `options-json` with `toJSON(... || '')` escaping so unset repository variables serialize as `""`, and forwards `CLAUDE_CODE_OAUTH_TOKEN` and `FALLBACK_CLAUDE_CODE_OAUTH_TOKEN`.
- The version-bump variant appends a downstream `pr-automerge-version-bump` job gated on `needs.review-pull-request.outputs.pipeline-outcome == 'pass'`, `needs.resolve-review-trigger.outputs.pr-author == '<app>[bot]'`, and `startsWith(needs.resolve-review-trigger.outputs.head-ref, 'version-bump/')`, reading the author and head branch resolved by `pr-review-resolve-trigger.yml` so version-bump automerge works after `workflow_run` reviews as well as `pull_request` and `workflow_dispatch` runs.

## Dependabot updates

A `pull_request` run that Dependabot starts gets [no Actions secrets and a read-only token](https://docs.github.com/en/code-security/reference/supply-chain-security/troubleshoot-dependabot/dependabot-on-actions), so it cannot review. Its completed `PR Require Checks` run instead starts this caller through [`workflow_run`](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows#workflow_run), on the default branch and with the usual secrets.

- **Which updates:** those whose `PR Require Checks` run succeeded and that the [Dependabot policy](../dependabot-policy/README.md) sends to an AI review. For any other update the run stops after the small `Resolve Dependabot Review` job. A repository's own `package-auto-merge` or `review-only-dependencies` setting starts no review: an agent session starts it.
- **How often:** one review per head commit within 24 hours, also when it fails. A repository in which 30 other Dependabot commits got a review in 24 hours gets no automatic review for the next one, and the run says so. Nothing starts that review later: an agent session reviews the update, or a new commit of Dependabot starts one. `run-name` formats `Dependabot review <head SHA>` when `github.event.workflow_run.actor.login == 'dependabot[bot]'` (for both 24-hour rules) and `PR review <head SHA>` for non-Dependabot `workflow_run` and `pull_request` runs (falling back to PR number for `workflow_dispatch`), so clean-pass deduplication and unblock PR resolution match earlier runs for the same head SHA.
- **After the review passes:** the review run itself merges nothing. The [merge run](../../distribution/README.md#dependabot-merges) reads the finished review and its file, and merges only a pass without a finding that a reviewer gave in that run. A verdict comment alone releases nothing.
- **Switch:** the repository variable [`DEPENDABOT_REVIEW_ENABLED`](../configuration-switches/switches.json) is `true`. Unset means off. While it is off, Dependabot `workflow_run` events skip every job, so the run needs no runner.
- **No review starts** where `AUTOMATION_LANES_ENABLED` or `AUTOMATION_LANES_REPO_ENABLED` is not `true`, or where this caller or a workflow named `PR Require Checks` is missing. The update then waits for an agent session.
