# PR review callers

Sync-managed thin callers for automated pull-request review lanes targeting `melodic-software/ci-workflows`'s `verify-trigger.yml`, `resolve-pr-review-trigger`, `review-pull-request.yml`, and (for the version-bump variant) `pr-automerge-version-bump.yml`.

## Ownership and delivery

Three files rendered from `renderPrReview` in [`distribution/render-workflow-callers.mjs`](../../distribution/render-workflow-callers.mjs) (verified in CI by `npm run lint:workflow-callers`):

| Manifest component | Source | Merges version bumps of |
| --- | --- | --- |
| `pr-review-caller` | `components/pr-review/on-pull-request-review.yml` | none |
| `pr-review-version-bump-caller` | `components/pr-review/on-pull-request-review-version-bump.yml` | `melodic-ai` |
| *(repo-local)* | `.github/workflows/on-pull-request-review.yml` | `melodic-standards-sync` |

- Every file lands at `.github/workflows/on-pull-request-review.yml`. A destination has one owner, so targets of the version-bump variant map it there via `dest-overrides`.
- The version-bump variant is separate because it grants `contents: write`. Give it only to a repository that receives version-bump pull requests.
- The `locally-owned` entries for `pr-review-caller` and `pr-review-version-bump-caller` in [`distribution/sync-manifest.yml`](../../distribution/sync-manifest.yml) name the repositories that opt out, each with its `reason`.

## Contract

- Triggers on `pull_request` (`opened`, `synchronize`, `ready_for_review`, `reopened`, `unlabeled`), on `workflow_run` for Dependabot (see [Dependabot updates](#dependabot-updates)) and on `workflow_dispatch` (`pr-number` required, `head-sha` optional defaulting to `""`, `stage` choice defaulting to `all`).
- Keeps job-level concurrency on `review-pull-request` after trigger filtering so unrelated events never cancel active reviews.
- Passes `options-json` with `toJSON(... || '')` escaping so unset repository variables serialize as `""`, and forwards `CLAUDE_CODE_OAUTH_TOKEN` and `FALLBACK_CLAUDE_CODE_OAUTH_TOKEN`.
- The version-bump variant appends a downstream `pr-automerge-version-bump` job gated on `needs.review-pull-request.outputs.pipeline-outcome == 'pass'`, `github.event.pull_request.user.login == '<app>[bot]'`, and `startsWith(github.event.pull_request.head.ref, 'version-bump/')`. A `workflow_run` review never starts it.

## Dependabot updates

A `pull_request` run that Dependabot starts gets [no Actions secrets and a read-only token](https://docs.github.com/en/code-security/reference/supply-chain-security/troubleshoot-dependabot/dependabot-on-actions), so it cannot review. Its `PR Require Checks` run instead starts this caller through [`workflow_run`](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows#workflow_run), on the default branch and with the usual secrets.

- **Which updates:** those that the [Dependabot policy](../dependabot-policy/README.md) sends to an AI review. For any other update the run stops after the small `Resolve Dependabot Review` job. A repository's own `package-auto-merge` or `review-only-dependencies` setting starts no review: a person starts it.
- **How often:** one review per head commit within 24 hours, also when it fails. A repository in which 30 other Dependabot commits got a review in 24 hours gets no automatic review for the next one, and the run says so. Nothing starts that review later: a person reviews the update, or a new commit of Dependabot starts one. `run-name` holds the head commit, because both rules read it.
- **After the review passes:** the review run itself merges nothing. The [merge run](../../distribution/README.md#dependabot-merges) reads the finished review and its file, and merges only a pass without a finding that a reviewer gave in that run. A verdict comment alone releases nothing.
- **Switch:** the repository variable [`DEPENDABOT_REVIEW_ENABLED`](../configuration-switches/switches.json) is `true`. Unset means off. While it is off, or when anyone but Dependabot started the checks, GitHub skips every job, so the run needs no runner.
- **No review starts** where `AUTOMATION_LANES_ENABLED` or `AUTOMATION_LANES_REPO_ENABLED` is not `true`, or where this caller or a workflow named `PR Require Checks` is missing. The update then waits for a person. `melodic-software/dotfiles` keeps [its own caller](../../distribution/sync-manifest.yml), so a change to this trigger must be repeated there.

## Reusable-workflow thin-caller template

When the caller moves to `melodic-software/ci-workflows/.github/workflows/pr-review-resolve-trigger.yml`, the `resolve-review-trigger` job switches from step-level `resolve-pr-review-trigger` to a `workflow_call` job so `on-pull-request-review.yml` carries `actions.lock: []` while preserving all `pull_request` activity types:

```yaml
  resolve-review-trigger:
    name: Resolve Review Trigger
    needs: [verify-trigger]
    if: >-
      ${{ !cancelled()
      && vars.AUTOMATION_LANES_ENABLED == 'true'
      && vars.AUTOMATION_LANES_REPO_ENABLED == 'true'
      && (github.event_name == 'pull_request'
        || needs.verify-trigger.outputs.proceed == 'true') }}
    permissions:
      contents: read
      pull-requests: read
    cache-mode: none
    uses: melodic-software/ci-workflows/.github/workflows/pr-review-resolve-trigger.yml@main
    with:
      event-name: ${{ github.event_name }}
      verify-proceed: ${{ needs.verify-trigger.outputs.proceed }}
      pr-number: ${{ inputs['pr-number'] }}
      head-sha: ${{ inputs['head-sha'] }}
```
