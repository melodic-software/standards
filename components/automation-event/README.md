# Automation event caller

One synced caller (`.github/workflows/on-automation-event.yml`) for eight automation lanes. `renderAutomationEvent` in [`distribution/render-automation-event-caller.mjs`](../../distribution/render-automation-event-caller.mjs) renders it. It calls `melodic-software/ci-workflows/.github/workflows/run-automation-lanes.yml@v1`, which knows which event belongs to which lane.

## Ownership and delivery

| Manifest component | Source | Destination |
| --- | --- | --- |
| `automation-event-caller` | `components/automation-event/on-automation-event.yml` | `.github/workflows/on-automation-event.yml` |

## Contract

- The repository variable `AUTOMATION_LANES` names the lanes that are on, separated by spaces: `command-label`, `gardening-schedule`, `issue-triage`, `pull-request-unblock`, `red-main-recovery`, `telemetry-schedule`, `work-admission`, `work-implement`. Without it no lane starts, so set it before the file arrives.
- `AUTOMATION_LANES_ENABLED`, `AUTOMATION_LANES_REPO_ENABLED` and `WORKFLOWS_DISABLED` still stop every lane.
- A lane must not be on here while its own caller file is active, or each event starts it twice.
- The caller grants the union of the permissions of the lanes. Each lane gets only its own.
- `on-pull-request-review.yml` and `on-ad-hoc-agent.yml` stay separate files: the merge check accepts a review only from a run of the first, and the second starts only by hand.
