# Telemetry schedule caller

Sync-managed thin caller (`.github/workflows/on-telemetry-schedule.yml`) rendered from `renderTelemetrySchedule` in [`distribution/render-workflow-callers.mjs`](../../distribution/render-workflow-callers.mjs) and distributed via `distribution/sync-manifest.yml` to run weekly zero-LLM telemetry analysis (`melodic-software/ci-workflows/.github/workflows/analyze-telemetry.yml`).

## Ownership and delivery

| Manifest component | Source | Destination |
| --- | --- | --- |
| `telemetry-schedule-caller` | `components/telemetry-schedule/on-telemetry-schedule.yml` | `.github/workflows/on-telemetry-schedule.yml` |

- The `locally-owned` entries for `telemetry-schedule-caller` in [`distribution/sync-manifest.yml`](../../distribution/sync-manifest.yml) name the repositories that opt out, each with its `reason`.

## Contract

- Triggers on weekly `schedule` (`13 5 * * 1`) and `workflow_dispatch` (`lookback-days` defaulting to `"14"`).
- The calling job tests `AUTOMATION_LANES_ENABLED` and `AUTOMATION_LANES_REPO_ENABLED`. It passes the result of `verify-trigger.yml`, which accepts a `workflow_dispatch` only on the default branch, as `verify-proceed`. The first job of the called workflow tests both switches again and lets only a `schedule` or a verified `workflow_dispatch` pass; the analysis depends on it.
- Zero LLM secrets (`allowedSecrets: {}`); passes `actions: read`, `contents: read`, `id-token: write`, `issues: write` and broker OIDC variables.
