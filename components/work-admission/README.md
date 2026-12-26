# Work admission caller

Sync-managed thin caller workflow (`.github/workflows/on-work-admission.yml`) rendered from `renderWorkAdmission` in [`distribution/render-workflow-callers.mjs`](../../distribution/render-workflow-callers.mjs) (verified in CI by `npm run lint:workflow-callers`) and distributed via `distribution/sync-manifest.yml` to opt-in repositories enrolled in automated work admission.

## Ownership and delivery

| Manifest component | Source | Destination |
| --- | --- | --- |
| `work-admission-caller` | `components/work-admission/on-work-admission.yml` | `.github/workflows/on-work-admission.yml` |

## Contract

- Triggers reactively on `workflow_run` (`On Issue Triage` and `PR Require Checks`, `branches: [main]`, `types: [completed]`), on daily `schedule` (`23 4 * * *`) as a safety sweep, and on `workflow_dispatch` (optional `issue-number`).
- Runs `melodic-software/ci-workflows/.github/workflows/verify-trigger.yml@main` only on default-branch `workflow_dispatch` runs when `AUTOMATION_LANES_ENABLED == 'true'` and `AUTOMATION_LANES_REPO_ENABLED == 'true'`.
- Calls `melodic-software/ci-workflows/.github/workflows/admit-work-items.yml@main` on `schedule`, verified `workflow_dispatch`, or successful non-`pull_request` `workflow_run` completions on `main` (zero runner allocation on PR or failing runs) with least-privilege permissions (`contents: read`, `id-token: write`, `issues: write`) and zero model secrets.
