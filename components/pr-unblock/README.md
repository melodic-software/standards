# PR unblock caller

Sync-managed thin caller workflow (`.github/workflows/on-pull-request-unblock.yml`)
rendered from `renderPrUnblock` in
[`distribution/render-workflow-callers.mjs`](../../distribution/render-workflow-callers.mjs)
(verified in CI by `npm run lint:workflow-callers`) and distributed via
`distribution/sync-manifest.yml` (`pr-unblock-caller`) to public repositories
enrolled in automated pull-request unblocking.

## Ownership and delivery

| Manifest component | Source | Effective destination | Runners (`verify` / `agent` / `control`) |
| --- | --- | --- | --- |
| `pr-unblock-caller` | `components/pr-unblock/on-pull-request-unblock.yml` | `.github/workflows/on-pull-request-unblock.yml` | `ubuntu-slim` / `ubuntu-24.04` / `ubuntu-slim` |

- `melodic-software/standards` carries the identical rendered caller at
  `.github/workflows/on-pull-request-unblock.yml`, and four public brokered
  targets (`automation-console`, `ci-runner`, `claude-code-account-rotation`,
  `pr-pipeline-sandbox`) manage `pr-unblock-caller` via `sync-manifest.yml`.
- `melodic-software/ci-workflows` marks `pr-unblock-caller` as `locally-owned`
  because it hosts `verify-trigger.yml` and `unblock-pull-request.yml` itself
  and invokes them via `$/`.
- `melodic-software/claude-code-plugins` marks `pr-unblock-caller` as
  `locally-owned` because it carries a specialized `On Review Signal` trigger
  and repo-local `resolve-unblock.sh` / merge-queue escalation jobs.
- Public repositories only: private repositories stay unenrolled under the `$0`
  GitHub-hosted billing policy and fail closed in `components/runner-policy/`.
- Consuming repositories must list `on-pull-request-unblock.yml` under
  `rules.dangerous-triggers.ignore` in their `.github/zizmor.yaml` overlay (or
  `.github/zizmor-local.yaml` in `standards`) on their default branch before
  enrolling so `pr-audit-workflows` resolves the overlay from `BASE_SHA`.

## Contract

- Triggers on `workflow_run` (`workflows: [On Pull Request Review, PR Require Checks]`,
  `types: [completed]`) and `workflow_dispatch` (`pr-number` required).
- Gates `workflow_dispatch` through
  `melodic-software/ci-workflows/.github/workflows/verify-trigger.yml@main`
  (`runner: ubuntu-slim`) on the default branch, and gates `workflow_run` on
  `AUTOMATION_LANES_ENABLED`, `AUTOMATION_LANES_REPO_ENABLED`, and a non-null
  `github.event.workflow_run.pull_requests[0].number` so non-PR runs (`main`
  pushes, schedules, dispatches) and cross-repo forks skip cleanly.
- Calls `melodic-software/ci-workflows/.github/workflows/unblock-pull-request.yml@main`
  with job-level non-canceling per-PR concurrency, `cache-mode: none`,
  least-privilege permissions (`actions: read`, `checks: read`, `contents: read`,
  `id-token: write`), `toJSON(...)`-escaped `options-json`, and the 5-secret
  `automations` OAuth/BYO preset (zero metered `CLAUDE_API_KEY` pass-through).
