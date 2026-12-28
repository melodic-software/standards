# PR unblock caller

Sync-managed thin caller workflow (`.github/workflows/on-pull-request-unblock.yml`) rendered from `renderPrUnblock` in [`distribution/render-workflow-callers.mjs`](../../distribution/render-workflow-callers.mjs) (verified in CI by `npm run lint:workflow-callers`) and distributed via `distribution/sync-manifest.yml` to the repositories enrolled in automated pull-request unblocking.

## Ownership and delivery

| Manifest component | Source | Destination |
| --- | --- | --- |
| `pr-unblock-caller` | `components/pr-unblock/on-pull-request-unblock.yml` | `.github/workflows/on-pull-request-unblock.yml` |

- Bounded private-repo enrollment is supported and strictly fail-closed: the caller proceeds on `workflow_run` only when `conclusion == 'failure'` (skipping passing, cancelled, skipped, or timed-out completions of both `PR Require Checks` and `On Pull Request Review` with `0` runner minutes; manual `workflow_dispatch` remains available) and permits private-repository runs only when `vars.CI_BUDGET_ACTIVE_TIER == 'tier-0-ghec'` (unset, unreadable, or any other tier stops private-repo unblocking; public repos are unaffected via `github.event.repository.private != true`), while `unblock-pull-request.yml` caps private-repo remediation to max 2 rounds on `tier-0-ghec` only.
- The `locally-owned` entries for `pr-unblock-caller` in [`distribution/sync-manifest.yml`](../../distribution/sync-manifest.yml) name the repositories that opt out, each with its `reason`.

## Contract

- Triggers on `workflow_run` (`workflows: [On Pull Request Review, PR Require Checks]`, `branches-ignore: ['gh-readonly-queue/**']`, `types: [completed]`) and `workflow_dispatch` (`pr-number` required). `main` stays eligible because [`workflow_run`](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows#workflow_run) starts `On Pull Request Review` on the default branch. Ignoring `main` would prevent those failed reviews from triggering Unblock.
- The calling job short-circuits all non-`failure` `workflow_run` completions of either upstream workflow without allocating a runner (manual `workflow_dispatch` covers edge cases such as timed-out runs), and enforces `github.event.repository.private != true || vars.CI_BUDGET_ACTIVE_TIER == 'tier-0-ghec'` (fail-closed on private repos) while forwarding `budget-tier` inside `options-json`. It passes the result of `verify-trigger.yml`, which accepts a `workflow_dispatch` only on the default branch, as `verify-proceed`. The called workflow tests both lane switches and resolves the pull request number: `workflow_dispatch` runs only with `verify-proceed == 'true'` and a pull request number, while `workflow_run` runs with an explicit pull request number or resolves a same-repository failure run (such as a failed `On Pull Request Review` whose `pull_requests` array is empty) from its verified `On Pull Request Review` run title or failed head SHA before entering the per-PR concurrency group. Non-PR runs and cross-repo forks stop before unblocking. Every other job depends on it.
- Runs for one pull request wait for each other in one concurrency group, where [a newer waiting run replaces an older one](https://docs.github.com/en/actions/how-tos/write-workflows/choose-when-workflows-run/control-workflow-concurrency). A refused manual run gets a group of its own, so it cannot replace a waiting run.
- Calls `melodic-software/ci-workflows/.github/workflows/unblock-pull-request.yml@v1` with job-level non-canceling per-PR concurrency, least-privilege permissions (`actions: read`, `checks: read`, `contents: read`, `id-token: write`, `pull-requests: read`), `toJSON(...)`-escaped `options-json`, and the two `automations` OAuth secrets (zero metered `CLAUDE_API_KEY` pass-through).
