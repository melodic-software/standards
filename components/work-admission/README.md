# Work admission caller

Sync-managed thin caller workflow (`.github/workflows/on-work-admission.yml`) rendered from `renderWorkAdmission` in [`distribution/render-workflow-callers.mjs`](../../distribution/render-workflow-callers.mjs) (verified in CI by `npm run lint:workflow-callers`) and distributed via `distribution/sync-manifest.yml` to opt-in repositories enrolled in automated work admission.

## Ownership and delivery

| Manifest component | Source | Destination |
| --- | --- | --- |
| `work-admission-caller` | `components/work-admission/on-work-admission.yml` | `.github/workflows/on-work-admission.yml` |

## Contract

- Triggers reactively on `workflow_run` (`On Issue Triage` and `PR Require Checks`, `branches: [main]`, `types: [completed]`), on daily `schedule` (`23 4 * * *`) as a safety sweep, and on `workflow_dispatch` (optional `issue-number`).
- Runs `melodic-software/ci-workflows/.github/workflows/verify-trigger.yml@main` only on default-branch `workflow_dispatch` runs. Both called workflows test the lane switches, `verify-trigger.yml` because of `run-when-disabled: false`.
- Calls `melodic-software/ci-workflows/.github/workflows/admit-work-items.yml@main` via `admit-work-items` on `schedule` or verified `workflow_dispatch` (unaffected by `CI_BUDGET_ACTIVE_TIER`), and via `admit-work-items-reactive` on successful same-repository (`head_repository.full_name == github.repository`) `workflow_run` completions whose triggering event is in the explicit allowlist (`issues`, `push`, `schedule`, `workflow_dispatch`) and gated fail-closed on private repositories (`github.event.repository.private != true || vars.CI_BUDGET_ACTIVE_TIER == 'tier-0-ghec'`), with zero runner allocation on skipped runs, least-privilege permissions (`contents: read`, `id-token: write`, `issues: write`), and zero model secrets.
