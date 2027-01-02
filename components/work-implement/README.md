# Work implement caller

Sync-managed thin caller workflow (`.github/workflows/on-work-implement.yml`) rendered from `renderWorkImplement` in [`distribution/render-workflow-callers.mjs`](../../distribution/render-workflow-callers.mjs) (verified in CI by `npm run lint:workflow-callers`) and distributed via `distribution/sync-manifest.yml` to every target that gives no reason against it there. `ci-workflows` and `standards` hold the shared parts themselves and need a caller of their own.

## Ownership and delivery

| Manifest component | Source | Destination |
| --- | --- | --- |
| `work-implement-caller` | `components/work-implement/on-work-implement.yml` | `.github/workflows/on-work-implement.yml` |

## Contract

- Each closed issue starts two short jobs on light runners while both lane switches are on: the check of the trigger and the choice of the next item. The run ends there when no slot is free or no item waits. In private repositories these jobs cost runner time.
- Triggers on `issues` (`labeled`; `closed`, because a closed issue can free a slot in the build queue: such a run takes the next item of the queue, never the closed issue), `workflow_run` (`PR Require Checks` on `branches: [main]`, `types: [completed]`), and `workflow_dispatch` (optional `issue-number`).
- Runs `melodic-software/ci-workflows/.github/workflows/verify-trigger.yml@v1` with `app-label: run:implement`, `trusted-workflow-run-path`, `trusted-workflow-run-job`, `bot-sender-ids`, and `run-when-disabled: false`, so that workflow tests both lane switches. `bot-sender-ids` holds the sender ID only when the action is `closed` and the sender is `melodic-automation-lanes[bot]`, which closes issues when it merges; otherwise it is empty, so a label that the app sets starts no run by itself: the next run of the queue takes the order ([who may order](../../standards/process/issue-tracker.md#order-a-build)). The token service refuses every other app for this event, so none is listed. The call is gated on `(github.event_name == 'workflow_dispatch' || github.event.label.name == 'run:implement' || github.event.action == 'closed' || (github.event.workflow_run.conclusion == 'success' && github.event.workflow_run.event != 'pull_request'))` (so other labels, PR runs, and failing `workflow_run` completions skip without booting a runner).
- Starts for the same issue run `implement-work-item` in `on-work-implement-<issue>` with static `queue: max` so waiting starts never cancel one another. Starts without an issue number (issue `closed`, `workflow_run`, or blank `workflow_dispatch`) run `allocate-work-item` in `on-work-implement-allocate` with static `queue: single`, which merges waiting starts into one and satisfies `vendor.github-workflows` JSON Schema validation.
- Guards `implement-work-item` on `github.event.label.name == 'run:implement' || inputs['issue-number']` and `allocate-work-item` on `github.event.action == 'closed' || github.event_name == 'workflow_run' || (github.event_name == 'workflow_dispatch' && !inputs['issue-number'])`, calling `melodic-software/ci-workflows/.github/workflows/implement-work-item.yml@v1` with least-privilege permissions (`contents: read`, `id-token: write`) and the `automations` OAuth secrets.
