# Automation event caller

One synced caller (`.github/workflows/on-automation-event.yml`) for seven automations. `renderAutomationEvent` in [`distribution/render-automation-event-caller.mjs`](../../distribution/render-automation-event-caller.mjs) renders it. It calls `melodic-software/ci-workflows/.github/workflows/run-automations.yml@v1`, which knows which event belongs to which automation.

## Ownership and delivery

| Manifest component | Source | Destination |
| --- | --- | --- |
| `automation-event-caller` | `components/automation-event/on-automation-event.yml` | `.github/workflows/on-automation-event.yml` |

## Contract

- The repository variable `AUTOMATIONS_ALLOWLIST` names the automations that may start, separated by spaces. The names are the options of the manual input `automation`. Without the variable nothing starts.
- A repository that still has its own caller files switches in this order: the file arrives with the variable unset, its active callers are paused, the variable gets the names of those automations, and one real start proves the switch. Without such files, set the variable first.
- `AUTOMATION_LANES_ENABLED`, `AUTOMATION_LANES_REPO_ENABLED` and `WORKFLOWS_DISABLED` still stop every automation.
- An automation must not be on the allowlist while its own caller file is active, or each event starts it twice.
- `work-admission` starts after `issue-triage` as a job of the same run (`run-work-admission-after-triage`), not from a `workflow_run` of On Issue Triage. Where both automations run, put them on the allowlist together, or admission no longer starts after triage.
- The caller grants the union of the permissions of the automations. Each automation gets only its own.
- `on-pull-request-review.yml` and `on-ad-hoc-agent.yml` stay separate files: the merge check accepts a review only from a run of the first, and the second starts only by hand.
