# Red-main recovery caller

Sync-managed thin caller (`.github/workflows/on-red-main-recovery.yml`) rendered from `renderRedMainRecovery` in [`distribution/render-workflow-callers.mjs`](../../distribution/render-workflow-callers.mjs) and distributed via `distribution/sync-manifest.yml` to invoke `melodic-software/ci-workflows/.github/workflows/recover-red-main.yml`.

## Ownership and delivery

| Manifest component | Source | Destination |
| --- | --- | --- |
| `red-main-recovery-caller` | `components/red-main-recovery/on-red-main-recovery.yml` | `.github/workflows/on-red-main-recovery.yml` |

- The `locally-owned` entries for `red-main-recovery-caller` in [`distribution/sync-manifest.yml`](../../distribution/sync-manifest.yml) name the repositories that opt out, each with its `reason`.

## Contract

- Triggers on `workflow_run` (`workflows: [PR Require Checks]`, `branches: [main]`, `types: [completed]`) and `workflow_dispatch` (`run-id`, `head-sha`, `workflow-name`, `close-cleared`).
- The calling job tests `AUTOMATION_LANES_ENABLED`, `AUTOMATION_LANES_REPO_ENABLED`, and skips passing (`conclusion == 'success'`) `workflow_run` completions so green runs do not boot a runner (cleared demotion issues are closed via manual `workflow_dispatch` with `close-cleared: true` or weekly sweep). It passes the result of `verify-trigger.yml`, which accepts a `workflow_dispatch` only on the default branch, as `verify-proceed`. The first job of the called workflow tests both switches again and judges the trigger: `workflow_dispatch` runs only with `true`, and `workflow_run` only for a `push` or `schedule` run, so a pull request from a fork branch named `main` stops there. Every other job depends on it.
- Recoveries of the default branch wait for each other in one concurrency group, where [a newer waiting run replaces an older one](https://docs.github.com/en/actions/how-tos/write-workflows/choose-when-workflows-run/control-workflow-concurrency). A refused run gets another group, so it cannot replace a waiting recovery: a manual run by its verdict, and a `workflow_run` by the event of the run that finished.
- Zero LLM secrets (`allowedSecrets: {}`); uses exact caller permissions (`actions: read`, `checks: read`, `contents: read`, `id-token: write`, `issues: write`, `pull-requests: write`) and broker OIDC variables for signed revert PRs and demotion issue tracking.
