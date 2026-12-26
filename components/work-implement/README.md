# Work implement caller

Sync-managed thin caller workflow (`.github/workflows/on-work-implement.yml`) rendered from `renderWorkImplement` in [`distribution/render-workflow-callers.mjs`](../../distribution/render-workflow-callers.mjs) (verified in CI by `npm run lint:workflow-callers`) and distributed via `distribution/sync-manifest.yml` to opt-in repositories enrolled in automated work implementation.

## Ownership and delivery

| Manifest component | Source | Destination |
| --- | --- | --- |
| `work-implement-caller` | `components/work-implement/on-work-implement.yml` | `.github/workflows/on-work-implement.yml` |

## Contract

- Triggers on `issues` (`field_added`), `workflow_run` (`PR Require Checks` on `branches: [main]`, `types: [completed]`), and `workflow_dispatch` (optional `issue-number`).
- Runs `melodic-software/ci-workflows/.github/workflows/verify-trigger.yml@main` with `app-field-name: Work status`, `app-field-option-name: agent-ready`, `trusted-workflow-run-path`, and `trusted-workflow-run-job`, gated on `AUTOMATION_LANES_ENABLED == 'true'`, `AUTOMATION_LANES_REPO_ENABLED == 'true'`, and `(github.event_name == 'workflow_dispatch' || github.event.issue_field_value.option.name == 'agent-ready' || (github.event.workflow_run.conclusion == 'success' && github.event.workflow_run.event != 'pull_request'))` (so non-`agent-ready` field changes, PR runs, and failing `workflow_run` completions skip without booting a runner).
- Guards `implement-work-item` on `github.event_name != 'issues' || github.event.issue_field_value.option.name == 'agent-ready'` and calls `melodic-software/ci-workflows/.github/workflows/implement-work-item.yml@main` with least-privilege permissions (`contents: read`, `id-token: write`) and the `automations` OAuth secrets.
