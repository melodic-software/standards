# Issue triage caller

Sync-managed thin caller workflow (`.github/workflows/on-issue-triage.yml`) rendered from `renderIssueTriage` in [`distribution/render-workflow-callers.mjs`](../../distribution/render-workflow-callers.mjs) (verified in CI by `npm run lint:workflow-callers`) and distributed via `distribution/sync-manifest.yml` to opt-in repositories enrolled in automated issue triage.

## Ownership and delivery

| Manifest component | Source | Destination |
| --- | --- | --- |
| `issue-triage-caller` | `components/issue-triage/on-issue-triage.yml` | `.github/workflows/on-issue-triage.yml` |

## Contract

- Triggers on `issues` (`opened`, `reopened`) and `workflow_dispatch` (`issue-number` required) with per-issue non-canceling concurrency.
- Runs `melodic-software/ci-workflows/.github/workflows/verify-trigger.yml@main` gated on `AUTOMATION_LANES_ENABLED == 'true'` and `AUTOMATION_LANES_REPO_ENABLED == 'true'`.
- Calls `melodic-software/ci-workflows/.github/workflows/triage-work-item.yml@main` with least-privilege permissions (`contents: read`, `id-token: write`, `issues: write`) and the `issue-lane` OAuth secrets.
