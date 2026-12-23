# Telemetry schedule callers

Sync-managed thin callers (`.github/workflows/on-telemetry-schedule.yml`) rendered from `renderTelemetrySchedule` in [`distribution/render-workflow-callers.mjs`](../../distribution/render-workflow-callers.mjs) and distributed via `distribution/sync-manifest.yml` to run daily zero-LLM telemetry analysis (`melodic-software/ci-workflows/.github/workflows/analyze-telemetry.yml`).

## Ownership and delivery

| Manifest component | Source | Effective destination | Runners (`verify` / `analyze`) | Ref |
| --- | --- | --- | --- | --- |
| `telemetry-schedule-caller` | `components/telemetry-schedule/on-telemetry-schedule.yml` | `.github/workflows/on-telemetry-schedule.yml` | `ubuntu-slim` / `ubuntu-slim` | `@main` |
| `telemetry-schedule-canary-caller` | `components/telemetry-schedule/on-telemetry-schedule-canary.yml` | `.github/workflows/on-telemetry-schedule.yml` (via `dest-overrides`) | `ubuntu-slim` / `ubuntu-slim` | `@main` |
| `telemetry-schedule-fleet-caller` | `components/telemetry-schedule/on-telemetry-schedule-fleet.yml` | `.github/workflows/on-telemetry-schedule.yml` (via `dest-overrides`) | `PRIVATE_CI_CONTROL_RUNNER` / `PRIVATE_CI_CONTROL_RUNNER` | `@main` |

- Public non-canary repositories manage `telemetry-schedule-caller` (`@main`); canary repositories (`claude-code-plugins`, `pr-pipeline-sandbox`) manage `telemetry-schedule-canary-caller` (`@main`).
- Private active repositories manage `telemetry-schedule-fleet-caller` (`@main`) routed entirely by the [private runner variables](../runner-policy/README.md#naming-the-managed-fleet-label-directly) (zero hosted exceptions needed).
- `melodic-software/ci-workflows` marks `telemetry-schedule-caller` as `locally-owned` because it hosts `analyze-telemetry.yml` itself and calls it via `$/`.
- `control-hub` and `knowledge-corpus` stay unenrolled.

## Contract

- Triggers on daily `schedule` (`13 5 * * *`) and `workflow_dispatch` (`lookback-days` defaulting to `"14"`).
- Gates `workflow_dispatch` through `verify-trigger.yml` on the default branch and gates `analyze-telemetry` on `AUTOMATION_LANES_ENABLED`, `AUTOMATION_LANES_REPO_ENABLED`, and schedule or verified dispatch.
- Zero LLM secrets (`allowedSecrets: {}`); passes `actions: read`, `contents: read`, `id-token: write`, `issues: write` and broker OIDC variables.
