# Gardening schedule caller

Sync-managed thin caller workflow (`.github/workflows/on-gardening-schedule.yml`) rendered from `renderGardeningSchedule` in [`distribution/render-workflow-callers.mjs`](../../distribution/render-workflow-callers.mjs) (verified in CI by `npm run lint:workflow-callers`) and distributed via `distribution/sync-manifest.yml` to public (`$0` Actions) repositories for weekly scheduled gardening and performance hill-climb passes.

## Ownership and delivery

| Manifest component | Source | Destination |
| --- | --- | --- |
| `gardening-schedule-caller` | `components/gardening-schedule/on-gardening-schedule.yml` | `.github/workflows/on-gardening-schedule.yml` |

## Contract

- Enrolled strictly on public (`$0` GitHub Actions) repositories; private repositories remain `workflow_dispatch`-only via `ad-hoc-agent-caller` so private Actions compute budgets stay protected.
- Triggers on staggered weekly schedules (`17 6 * * 1` Monday `simplify-code`, `17 6 * * 2` Tuesday `tidy-code`, `17 6 * * 3` Wednesday `perf-hill-climb`, `17 6 * * 4` Thursday `retro-audit`, `17 6 * * 5` Friday `doc-ablation`, all defaulting to `readonly` mode) and supports `workflow_dispatch` (`simplify-code`, `tidy-code`, `scan-architecture`, `doc-ablation`, `retro-audit`, `perf-hill-climb`), gated on `AUTOMATION_LANES_ENABLED == 'true'`, `AUTOMATION_LANES_REPO_ENABLED == 'true'`, and `github.ref == format('refs/heads/{0}', github.event.repository.default_branch)` before any runner starts.
- Delegates directly to `melodic-software/ci-workflows/.github/workflows/ad-hoc-agent.yml@main` (`actions.lock: []`) with least-privilege permissions (`actions: read`, `contents: read`, `id-token: write`, `issues: read`, `pull-requests: read`) and the `automations` role secrets.
