# Gardening schedule caller

Sync-managed thin caller workflow (`.github/workflows/on-gardening-schedule.yml`) rendered from `GARDENING_LANES` in [`distribution/render-opt-in-callers.mjs`](../../distribution/render-opt-in-callers.mjs) (verified in CI by `npm run lint:workflow-callers`) and distributed via `distribution/sync-manifest.yml` to public (`$0` Actions) repositories for weekly scheduled gardening and performance hill-climb passes.

## Ownership and delivery

| Manifest component | Source | Destination |
| --- | --- | --- |
| `gardening-schedule-caller` | `components/gardening-schedule/on-gardening-schedule.yml` | `.github/workflows/on-gardening-schedule.yml` |

## Contract

- Enrolled strictly on public (`$0` GitHub Actions) repositories; private repositories remain `workflow_dispatch`-only via `ad-hoc-agent-caller` so private Actions compute budgets stay protected.
- Runs one capability per weekday. Monday `simplify-code` and Tuesday `tidy-code` run in `draft-pr` mode; Wednesday `perf-hill-climb`, Thursday `retro-audit`, and Friday `doc-ablation` run in `readonly` mode. A `workflow_dispatch` run uses the chosen mode (default `readonly`).
- `max-open-prs: 1` skips a `draft-pr` run while the repository still has an open pull request from the same capability. A draft gets no AI review and cannot auto-merge until a person marks it ready.
- Starts no runner unless both lane switches are on and the ref is the default branch.
- Delegates directly to `melodic-software/ci-workflows/.github/workflows/ad-hoc-agent.yml@main` (`actions.lock: []`) with least-privilege permissions (`actions: read`, `contents: read`, `id-token: write`, `issues: read`, `pull-requests: read`) and the `automations` role secrets.
