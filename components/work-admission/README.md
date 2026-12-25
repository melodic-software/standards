# Work admission caller

Sync-managed thin caller workflow (`.github/workflows/on-work-admission.yml`) rendered from `renderWorkAdmission` in [`distribution/render-workflow-callers.mjs`](../../distribution/render-workflow-callers.mjs) (verified in CI by `npm run lint:workflow-callers`) and distributed via `distribution/sync-manifest.yml` to opt-in repositories enrolled in automated work admission.

## Ownership and delivery

| Manifest component | Source | Destination |
| --- | --- | --- |
| `work-admission-caller` | `components/work-admission/on-work-admission.yml` | `.github/workflows/on-work-admission.yml` |

## Contract

- Triggers on daily `schedule` (`23 4 * * *`) and `workflow_dispatch` (optional `issue-number`).
- Runs `melodic-software/ci-workflows/.github/workflows/verify-trigger.yml@main` only on default-branch `workflow_dispatch` runs when `AUTOMATION_LANES_ENABLED == 'true'` and `AUTOMATION_LANES_REPO_ENABLED == 'true'` (so scheduled runs skip `verify-trigger`).
- Calls `melodic-software/ci-workflows/.github/workflows/admit-work-items.yml@main` on `schedule` or verified `workflow_dispatch` with least-privilege permissions (`contents: read`, `id-token: write`, `issues: write`) and zero model secrets.
