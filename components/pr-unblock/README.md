# PR unblock caller

Sync-managed thin caller workflow (`.github/workflows/on-pull-request-unblock.yml`) rendered from `renderPrUnblock` in [`distribution/render-workflow-callers.mjs`](../../distribution/render-workflow-callers.mjs) (verified in CI by `npm run lint:workflow-callers`) and distributed via `distribution/sync-manifest.yml` to the repositories enrolled in automated pull-request unblocking.

## Ownership and delivery

| Manifest component | Source | Destination |
| --- | --- | --- |
| `pr-unblock-caller` | `components/pr-unblock/on-pull-request-unblock.yml` | `.github/workflows/on-pull-request-unblock.yml` |

- `melodic-software/standards` carries the byte-exact copy at the same destination.
- Private repositories have no caller: the workflow starts at least two jobs after every completed PR check and review run, which costs too many of their included Actions minutes. Add a private caller once the workflow starts jobs only for a blocked pull request.
- The `locally-owned` entries for `pr-unblock-caller` in [`distribution/sync-manifest.yml`](../../distribution/sync-manifest.yml) name the repositories that opt out, each with its `reason`.

## Contract

- Triggers on `workflow_run` (`workflows: [On Pull Request Review, PR Require Checks]`, `types: [completed]`) and `workflow_dispatch` (`pr-number` required).
- The calling job tests `AUTOMATION_LANES_ENABLED` and `AUTOMATION_LANES_REPO_ENABLED`. It passes the result of `verify-trigger.yml`, which accepts a `workflow_dispatch` only on the default branch, as `verify-proceed`. The first job of the called workflow tests both switches again and judges the trigger: `workflow_dispatch` runs only with `true`, and `workflow_run` only with a pull request number, so non-PR runs (`main` pushes, schedules, dispatches) and cross-repo forks stop there. Every other job depends on it.
- In this caller, a manual run that `verify-trigger.yml` refuses has a concurrency group of its own, so it does not [replace a run that waits here](https://docs.github.com/en/actions/how-tos/write-workflows/choose-when-workflows-run/control-workflow-concurrency) for that pull request. The called workflow has a second group, which a refused run also enters before it is judged.
- Calls `melodic-software/ci-workflows/.github/workflows/unblock-pull-request.yml` (`@main` for every consumer) with job-level non-canceling per-PR concurrency, least-privilege permissions (`actions: read`, `checks: read`, `contents: read`, `id-token: write`), `toJSON(...)`-escaped `options-json`, and the two `automations` OAuth secrets (zero metered `CLAUDE_API_KEY` pass-through).
