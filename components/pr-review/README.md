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
- `melodic-software/ci-workflows` marks `pr-review-caller` as `locally-owned` because it hosts the reusable workflows and invokes them via `$/`.
- `melodic-software/dotfiles` marks `pr-review-version-bump-caller` as `locally-owned` while its repo-local workflow tests pin `resolve-dispatch`, `cache-mode: none`, and broker-free `options-json`.

## Contract

- Triggers on `pull_request` (`opened`, `synchronize`, `ready_for_review`, `reopened`, `unlabeled`) and `workflow_dispatch` (`pr-number` required, `head-sha` optional defaulting to `""`, `stage` choice defaulting to `all`).
- Keeps job-level concurrency on `review-pull-request` after trigger filtering so unrelated events never cancel active reviews.
- Passes `options-json` with `toJSON(... || '')` escaping so unset repository variables serialize as `""`, and forwards `CLAUDE_CODE_OAUTH_TOKEN` and `FALLBACK_CLAUDE_CODE_OAUTH_TOKEN`.
- The version-bump variant appends a downstream `pr-automerge-version-bump` job gated on `needs.review-pull-request.outputs.pipeline-outcome == 'pass'`, `github.event.pull_request.user.login == '<app>[bot]'`, and `startsWith(github.event.pull_request.head.ref, 'version-bump/')` (no `workflow_run` trigger, Zizmor-clean).

## Wave 1 reusable-workflow thin-caller template

Once `melodic-software/ci-workflows/.github/workflows/pr-review-resolve-trigger.yml` is live on the target channel (`@main` canary in `pr-pipeline-sandbox`, then `@v1` / `@stable`), the `resolve-review-trigger` job switches from step-level `resolve-pr-review-trigger` to a `workflow_call` job so `on-pull-request-review.yml` carries `actions.lock: []` while preserving all `pull_request` activity types:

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
    uses: melodic-software/ci-workflows/.github/workflows/pr-review-resolve-trigger.yml@v1
    with:
      event-name: ${{ github.event_name }}
      verify-proceed: ${{ needs.verify-trigger.outputs.proceed }}
      pr-number: ${{ inputs['pr-number'] }}
      head-sha: ${{ inputs['head-sha'] }}
```
