# PR review callers

Sync-managed thin callers for automated pull-request review lanes targeting
`melodic-software/ci-workflows`'s `verify-trigger.yml@main`,
`resolve-pr-review-trigger@main`, `review-pull-request.yml@main`, and
(for version-bump-enabled variants) `pr-automerge-version-bump.yml@main`.

## Ownership and delivery

Five files rendered from one parameterized `renderPrReview` template in
[`distribution/render-workflow-callers.mjs`](../../distribution/render-workflow-callers.mjs)
(verified in CI by `npm run lint:workflow-callers`):

| Manifest component | Source | Effective destination | Runners (`verify` / `resolve` / `agent` / `control`) | Version-bump automerge |
| --- | --- | --- | --- | --- |
| `pr-review-caller` | `components/pr-review/on-pull-request-review.yml` | `.github/workflows/on-pull-request-review.yml` | `ubuntu-slim` / `ubuntu-slim` / `ubuntu-24.04` / `ubuntu-slim` | none |
| `pr-review-version-bump-caller` | `components/pr-review/on-pull-request-review-version-bump.yml` | `.github/workflows/on-pull-request-review.yml` (via `dest-overrides`) | `ubuntu-slim` / `ubuntu-slim` / `ubuntu-24.04` / `ubuntu-slim` | `melodic-ai` on `ubuntu-slim` |
| `pr-review-fleet-caller` | `components/pr-review/on-pull-request-review-fleet.yml` | `.github/workflows/on-pull-request-review.yml` (via `dest-overrides`) | `melodic-ubuntu-24.04-x64` / `melodic-ubuntu-24.04-x64` / `melodic-review-ubuntu-24.04-x64` / `ubuntu-slim` | none |
| `pr-review-fleet-version-bump-caller` | `components/pr-review/on-pull-request-review-fleet-version-bump.yml` | `.github/workflows/on-pull-request-review.yml` (via `dest-overrides`) | `melodic-ubuntu-24.04-x64` / `melodic-ubuntu-24.04-x64` / `melodic-review-ubuntu-24.04-x64` / `ubuntu-slim` | `melodic-ai` on `melodic-ubuntu-24.04-x64` |
| *(repo-local)* | `.github/workflows/on-pull-request-review.yml` | `melodic-software/standards` | `ubuntu-slim` / `ubuntu-slim` / `ubuntu-24.04` / `ubuntu-slim` | `melodic-standards-sync` on `ubuntu-slim` |

- `melodic-software/standards` renders its own `.github/workflows/on-pull-request-review.yml`
  from the same `renderPrReview` template with `versionBumpAutomerge` enabled for
  `melodic-standards-sync` on `ubuntu-slim`.
- `melodic-software/ci-workflows` marks `pr-review-caller` as `locally-owned`
  because it hosts the reusable workflows and invokes them via `$/`.
- `melodic-software/dotfiles` marks `pr-review-fleet-version-bump-caller` as
  `locally-owned` while its repo-local workflow tests pin `resolve-dispatch`,
  `cache-mode: none`, and broker-free `options-json`.
- Fleet targets map `pr-review-fleet-caller` or `pr-review-fleet-version-bump-caller`
  to `.github/workflows/on-pull-request-review.yml` via `dest-overrides` and carry
  a `privileged-control-plane` exception for `review-pull-request` (`control-runner: ubuntu-slim`)
  in `.github/runner-policy.json`.

## Contract

- Triggers on `pull_request` (`opened`, `ready_for_review`, `reopened`) and
  `workflow_dispatch` (`pr-number` required, `head-sha` optional defaulting to
  `""`, `stage` choice defaulting to `all`). Intermediate `synchronize` pushes
  and `unlabeled` events are omitted so LLM review runs at completion/readiness
  or explicit `workflow_dispatch` rather than on every draft/in-progress push;
  deterministic checks (`pr-require-checks.yml` / `CI Status` and
  `pr-check-contract.yml`) still run on every `synchronize` push, and
  `review-pull-request.yml` uses deterministic `merge-risk` to decide whether
  `security-review` runs.
- Keeps job-level concurrency on `review-pull-request` after trigger filtering
  so unrelated events never cancel active reviews.
- Passes `options-json` with `toJSON(... || '')` escaping so unset repository
  variables serialize as `""`, and forwards the 5-secret review preset
  (`CLAUDE_CODE_OAUTH_TOKEN`, `FALLBACK_CLAUDE_CODE_OAUTH_TOKEN`,
  `CUSTOM_AGENT_TOKEN`, `GEMINI_API_KEY`, `OPENAI_API_KEY`).
- When `versionBumpAutomerge` is configured, appends a downstream
  `pr-automerge-version-bump` job gated on
  `needs.review-pull-request.outputs.pipeline-outcome == 'pass'`,
  `github.event.pull_request.user.login == '<appSlug>[bot]'`, and
  `startsWith(github.event.pull_request.head.ref, 'version-bump/')`
  (no `workflow_run` trigger, Zizmor-clean).
