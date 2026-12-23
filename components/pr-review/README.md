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
