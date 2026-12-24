# Work admission caller

Sync-managed thin caller workflow (`.github/workflows/on-work-admission.yml`) rendered from `renderWorkAdmission` in [`distribution/render-workflow-callers.mjs`](../../distribution/render-workflow-callers.mjs) (verified in CI by `npm run lint:workflow-callers`) and distributed via `distribution/sync-manifest.yml` to opt-in repositories enrolled in automated work admission.

## Ownership and delivery

| Manifest component | Source | Destination |
| --- | --- | --- |
| `work-admission-caller` | `components/work-admission/on-work-admission.yml` | `.github/workflows/on-work-admission.yml` |

## Contract

- Triggers on `schedule`, `workflow_run` (`PR Require Checks` on `branches: [main]`, `types: [completed]`), and `workflow_dispatch` (optional `issue-number`).
- Runs `melodic-software/ci-workflows/.github/workflows/verify-trigger.yml@main` with `trusted-workflow-run-path` (`.github/workflows/pr-require-checks.yml`) and `trusted-workflow-run-job` (`CI Status`), gated on `AUTOMATION_LANES_ENABLED == 'true'` and `AUTOMATION_LANES_REPO_ENABLED == 'true'`.
- Calls `melodic-software/ci-workflows/.github/workflows/admit-work-items.yml@main` with least-privilege permissions (`contents: read`, `id-token: write`, `issues: write`) and zero model secrets.
