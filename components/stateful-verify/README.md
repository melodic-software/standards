# Stateful verification caller

Sync-managed thin caller workflow (`.github/workflows/pr-verify-stateful.yml`) rendered from `renderStatefulVerify` in [`distribution/render-workflow-callers.mjs`](../../distribution/render-workflow-callers.mjs) (verified in CI by `npm run lint:workflow-callers`) and distributed via `distribution/sync-manifest.yml` to opt-in repositories configured with `checks.statefulVerification` in `automation.json`.

## Ownership and delivery

| Manifest component | Source | Destination |
| --- | --- | --- |
| `stateful-verify-caller` | `components/stateful-verify/pr-verify-stateful.yml` | `.github/workflows/pr-verify-stateful.yml` |

## Contract

- Triggers on `pull_request` (`opened`, `synchronize`, `reopened`, `ready_for_review`) and `workflow_dispatch` (optional `enforcement-mode`, defaulting to `advisory`) with per-PR cancel-in-progress concurrency.
- Delegates directly to `melodic-software/ci-workflows/.github/workflows/pr-verify-stateful.yml@main` (`actions.lock: []`) with `contents: read` and `pull-requests: write` (`attach-pr-artifact: true`) and zero model secrets.
