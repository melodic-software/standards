# Red-main recovery callers

Sync-managed thin callers (`.github/workflows/on-red-main-recovery.yml`) rendered from `renderRedMainRecovery` in [`distribution/render-workflow-callers.mjs`](../../distribution/render-workflow-callers.mjs) and distributed via `distribution/sync-manifest.yml` to invoke `melodic-software/ci-workflows/.github/workflows/recover-red-main.yml`.

## Ownership and delivery

| Manifest component | Source | Effective destination | Runners (`verify` / `recover`) | Ref |
| --- | --- | --- | --- | --- |
| `red-main-recovery-caller` | `components/red-main-recovery/on-red-main-recovery.yml` | `.github/workflows/on-red-main-recovery.yml` | `ubuntu-slim` / `ubuntu-24.04` | `@stable` |
| `red-main-recovery-canary-caller` | `components/red-main-recovery/on-red-main-recovery-canary.yml` | `.github/workflows/on-red-main-recovery.yml` (via `dest-overrides`) | `ubuntu-slim` / `ubuntu-24.04` | `@main` |
| `red-main-recovery-fleet-caller` | `components/red-main-recovery/on-red-main-recovery-fleet.yml` | `.github/workflows/on-red-main-recovery.yml` (via `dest-overrides`) | `melodic-ubuntu-24.04-x64` / `melodic-ubuntu-24.04-x64` | `@stable` |

- Public non-canary repositories manage `red-main-recovery-caller` (`@stable`); canary repositories (`claude-code-plugins`, `pr-pipeline-sandbox`) manage `red-main-recovery-canary-caller` (`@main`).
- Private active repositories manage `red-main-recovery-fleet-caller` (`@stable`) routed entirely to `melodic-ubuntu-24.04-x64` under the `$0` private GitHub-hosted billing policy (zero hosted exceptions needed).
- `melodic-software/ci-workflows` marks `red-main-recovery-caller` as `locally-owned` because it hosts `recover-red-main.yml` itself and calls it via `$/`.
- `control-hub` and `knowledge-corpus` stay unenrolled.
- Consuming repositories must list `on-red-main-recovery.yml` under `rules.dangerous-triggers.ignore` in their `.github/zizmor.yaml` overlay on their default branch before enforcing `pr-audit-workflows`.

## Contract

- Triggers on `workflow_run` (`workflows: [PR Require Checks]`, `branches: [main]`, `types: [completed]`) and `workflow_dispatch` (`run-id`, `head-sha`, `workflow-name`, `close-cleared`).
- Gates `workflow_dispatch` through `verify-trigger.yml` on the default branch and gates `workflow_run` on `AUTOMATION_LANES_ENABLED`, `AUTOMATION_LANES_REPO_ENABLED`, and `github.event.workflow_run.event == 'push'` so external fork pull requests and feature branches never invoke `recover-red-main.yml`.
- Zero LLM secrets (`allowedSecrets: {}`); uses exact caller permissions (`actions: read`, `checks: read`, `contents: read`, `id-token: write`, `issues: write`, `pull-requests: write`) and broker OIDC variables for signed revert PRs and demotion issue tracking.
