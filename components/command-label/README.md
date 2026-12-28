# Command label caller

Sync-managed thin caller workflow (`.github/workflows/on-command-label.yml`) rendered from `renderCommandLabel` in [`distribution/render-workflow-callers.mjs`](../../distribution/render-workflow-callers.mjs) (verified in CI by `npm run lint:workflow-callers`) and distributed via `distribution/sync-manifest.yml` to opt-in repositories enrolled in command-label exploration and research.

## Ownership and delivery

| Manifest component | Source | Destination |
| --- | --- | --- |
| `command-label-caller` | `components/command-label/on-command-label.yml` | `.github/workflows/on-command-label.yml` |

## Contract

- Triggers on `issues` (`labeled`) and `workflow_dispatch` (`issue-number` required, `command-label` choice `needs-exploration` or `needs-research`).
- Runs `melodic-software/ci-workflows/.github/workflows/verify-trigger.yml@main` with `app-label` restricted to `needs-exploration,needs-research` and `run-when-disabled: false`, so that workflow tests both lane switches. The call is gated on `github.event.sender.type != 'Bot'` and `(github.event_name != 'issues' || github.event.label.name == 'needs-exploration' || github.event.label.name == 'needs-research')` (so unrelated issue labels and bot-applied labels skip without booting a runner).
- Calls `melodic-software/ci-workflows/.github/workflows/explore.yml@main` or `research.yml@main` with per-issue job concurrency, least-privilege permissions (`contents: read`, `id-token: write`, `issues: write`), and the `automations` OAuth secrets.
