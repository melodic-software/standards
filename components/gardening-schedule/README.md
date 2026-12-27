# Gardening schedule caller

[`GARDENING_LANES`](../../distribution/render-opt-in-callers.mjs) defines the weekday schedule. `npm run lint:workflow-callers` checks both generated copies.

## Ownership and delivery

| Manifest component | Source | Destination |
| --- | --- | --- |
| `gardening-schedule-caller` | `components/gardening-schedule/on-gardening-schedule.yml` | `.github/workflows/on-gardening-schedule.yml` |

## Contract

- The [sync manifest](../../distribution/sync-manifest.yml) enrolls only public repositories. Runs require both lane switches and the default branch.
- Monday `simplify-code` and Tuesday `tidy-code` run in `draft-pr` mode. Wednesday `perf-hill-climb`, Thursday `retro-audit`, Friday `doc-ablation` and unrecognized schedules stay `readonly`.
- Manual runs use the operator's chosen mode, defaulting to `readonly`.
- `max-open-prs: 1` skips a `draft-pr` run while the repository has an open pull request from the same capability.
- Delegates directly to `melodic-software/ci-workflows/.github/workflows/ad-hoc-agent.yml@main` (`actions.lock: []`) with least-privilege permissions (`actions: read`, `contents: read`, `id-token: write`, `issues: read`, `pull-requests: read`) and the `automations` role secrets.
