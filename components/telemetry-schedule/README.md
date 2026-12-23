# Telemetry schedule caller

Sync-managed thin caller (`.github/workflows/on-telemetry-schedule.yml`) rendered from `renderTelemetrySchedule` in [`distribution/render-workflow-callers.mjs`](../../distribution/render-workflow-callers.mjs) and distributed via `distribution/sync-manifest.yml` to run daily zero-LLM telemetry analysis (`melodic-software/ci-workflows/.github/workflows/analyze-telemetry.yml`).

## Ownership and delivery

| Manifest component | Source | Destination |
| --- | --- | --- |
| `telemetry-schedule-caller` | `components/telemetry-schedule/on-telemetry-schedule.yml` | `.github/workflows/on-telemetry-schedule.yml` |

- `melodic-software/ci-workflows` marks `telemetry-schedule-caller` as `locally-owned` because it hosts `analyze-telemetry.yml` itself and has no workflow that calls it.

## Contract

- Triggers on daily `schedule` (`13 5 * * *`) and `workflow_dispatch` (`lookback-days` defaulting to `"14"`).
- Gates `workflow_dispatch` through `verify-trigger.yml` on the default branch and gates `analyze-telemetry` on `AUTOMATION_LANES_ENABLED`, `AUTOMATION_LANES_REPO_ENABLED`, and schedule or verified dispatch.
- Zero LLM secrets (`allowedSecrets: {}`); passes `actions: read`, `contents: read`, `id-token: write`, `issues: write` and broker OIDC variables.
