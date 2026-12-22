# PR review callers

Sync-managed thin callers for automated pull-request review lanes targeting
`melodic-software/ci-workflows`'s `verify-trigger.yml@main`,
`resolve-pr-review-trigger@main`, and `review-pull-request.yml@main`.

## Ownership and delivery

Two files, one per `runner-policy` inventory, rendered from one parameterized
template in [`distribution/render-workflow-callers.mjs`](../../distribution/render-workflow-callers.mjs)
(verified in CI by `npm run lint:workflow-callers`):

| Manifest component | Source | Effective destination | Runners (`verify` / `resolve` / `agent` / `control`) |
| --- | --- | --- | --- |
| `pr-review-caller` | `on-pull-request-review.yml` | `.github/workflows/on-pull-request-review.yml` | `ubuntu-slim` / `ubuntu-slim` / `ubuntu-24.04` / `ubuntu-slim` |
| `pr-review-fleet-caller` | `on-pull-request-review-fleet.yml` | `.github/workflows/on-pull-request-review.yml` (via `dest-overrides`) | `melodic-ubuntu-24.04-x64` / `melodic-ubuntu-24.04-x64` / `melodic-review-ubuntu-24.04-x64` / `ubuntu-slim` |

- `melodic-software/standards` carries the byte-exact copy of
  `on-pull-request-review.yml` at `.github/workflows/on-pull-request-review.yml`.
- `melodic-software/ci-workflows` marks `pr-review-caller` as `locally-owned`
  because it hosts the reusable workflows and invokes them via `$/`.
- Fleet targets map `pr-review-fleet-caller` to
  `.github/workflows/on-pull-request-review.yml` via `dest-overrides` and carry
  a `privileged-control-plane` exception for `review-pull-request` (`control-runner: ubuntu-slim`)
  in `.github/runner-policy.json`.

## Contract

- Triggers on `pull_request` (`opened`, `synchronize`, `ready_for_review`,
  `reopened`, `unlabeled`) and `workflow_dispatch` (`pr-number` required,
  `head-sha` optional defaulting to `""`, `stage` choice defaulting to `all`).
- Keeps job-level concurrency on `review-pull-request` after trigger filtering
  so unrelated events never cancel active reviews.
- Passes `options-json` with `toJSON(... || '')` escaping so unset repository
  variables serialize as `""`, and forwards the 5-secret review preset
  (`CLAUDE_CODE_OAUTH_TOKEN`, `FALLBACK_CLAUDE_CODE_OAUTH_TOKEN`,
  `CUSTOM_AGENT_TOKEN`, `GEMINI_API_KEY`, `OPENAI_API_KEY`).
