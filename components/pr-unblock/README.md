# PR unblock callers

Sync-managed thin caller workflows (`.github/workflows/on-pull-request-unblock.yml`) rendered from `renderPrUnblock` in [`distribution/render-workflow-callers.mjs`](../../distribution/render-workflow-callers.mjs) (verified in CI by `npm run lint:workflow-callers`) and distributed via `distribution/sync-manifest.yml` to active public and private repositories enrolled in automated pull-request unblocking.

## Ownership and delivery

| Manifest component | Source | Effective destination | Runners (`verify` / `agent` / `control`) | Ref |
| --- | --- | --- | --- | --- |
| `pr-unblock-caller` | `components/pr-unblock/on-pull-request-unblock.yml` | `.github/workflows/on-pull-request-unblock.yml` | `ubuntu-slim` / `ubuntu-24.04` / `ubuntu-slim` | `@stable` |
| `pr-unblock-canary-caller` | `components/pr-unblock/on-pull-request-unblock-canary.yml` | `.github/workflows/on-pull-request-unblock.yml` (via `dest-overrides`) | `ubuntu-slim` / `ubuntu-24.04` / `ubuntu-slim` | `@main` |
| `pr-unblock-fleet-caller` | `components/pr-unblock/on-pull-request-unblock-fleet.yml` | `.github/workflows/on-pull-request-unblock.yml` (via `dest-overrides`) | `melodic-ubuntu-24.04-x64` / `melodic-ubuntu-24.04-x64` / `melodic-ubuntu-24.04-x64` | `@stable` |
| *(repo-local)* | `.github/workflows/on-pull-request-unblock.yml` | `melodic-software/standards` | `ubuntu-slim` / `ubuntu-24.04` / `ubuntu-slim` | `@main` |

- Public non-canary targets manage `pr-unblock-caller` (`@stable`); `pr-pipeline-sandbox` manages `pr-unblock-canary-caller` (`@main`).
- Private active code/config/IaC targets manage `pr-unblock-fleet-caller` (`@stable`) routed entirely to `melodic-ubuntu-24.04-x64` under the `$0` private GitHub-hosted billing policy (zero hosted exceptions needed).
- `melodic-software/ci-workflows` marks `pr-unblock-caller` as `locally-owned` because it hosts `verify-trigger.yml` and `unblock-pull-request.yml` itself and invokes them via `$/`.
- `melodic-software/claude-code-plugins` marks `pr-unblock-caller` as `locally-owned` because it carries a specialized `On Review Signal` trigger and repo-local `resolve-unblock.sh` / merge-queue escalation jobs.
- `control-hub` and `knowledge-corpus` stay unenrolled.
- Consuming repositories must list `on-pull-request-unblock.yml` under `rules.dangerous-triggers.ignore` in their `.github/zizmor.yaml` overlay (or `.github/zizmor-local.yaml` in `standards`) on their default branch before enrolling so `pr-audit-workflows` resolves the overlay from `BASE_SHA`.

## Contract

- Triggers on `workflow_run` (`workflows: [On Pull Request Review, PR Require Checks]`, `types: [completed]`) and `workflow_dispatch` (`pr-number` required).
- Gates `workflow_dispatch` through `verify-trigger.yml` on the default branch, and gates `workflow_run` on `AUTOMATION_LANES_ENABLED`, `AUTOMATION_LANES_REPO_ENABLED`, and a non-null `github.event.workflow_run.pull_requests[0].number` so non-PR runs (`main` pushes, schedules, dispatches) and cross-repo forks skip cleanly.
- Calls `melodic-software/ci-workflows/.github/workflows/unblock-pull-request.yml` (`@stable` for non-canary consumers, `@main` for canary/bootstrap consumers) with job-level non-canceling per-PR concurrency, least-privilege permissions (`actions: read`, `checks: read`, `contents: read`, `id-token: write`), `toJSON(...)`-escaped `options-json`, and the 5-secret `automations` OAuth/BYO preset (zero metered `CLAUDE_API_KEY` pass-through).
