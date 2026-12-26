# PR merge caller

Sync-managed thin caller workflow (`.github/workflows/on-pull-request-merge.yml`) rendered from `renderPrMerge` in [`distribution/render-workflow-callers.mjs`](../../distribution/render-workflow-callers.mjs) (verified in CI by `npm run lint:workflow-callers`) and distributed via `distribution/sync-manifest.yml` to opt-in repositories enrolled in per-repository automated pull-request merging.

## Ownership and delivery

| Manifest component | Source | Destination |
| --- | --- | --- |
| `pr-merge-caller` | `components/pr-merge/on-pull-request-merge.yml` | `.github/workflows/on-pull-request-merge.yml` |

- Repositories that enroll in `pr-merge-caller` are excluded from `.github/workflows/pr-automerge-dependabot-fleet.yml` via `distribution/select-dependabot-fleet.sh` so each repository keeps a single auto-merge authority. Because `on-pull-request-merge.yml` triggers strictly on `workflow_dispatch` (manual or console-driven dispatch, not automatic PR/Dependabot triggers), repositories relying on hourly automated merging of Dependabot and reviewed session PRs should remain in `MERGE_REPOSITORIES` of `pr-automerge-dependabot-fleet.yml` rather than enrolling in `pr-merge-caller`.

## Contract

- Triggers strictly on `workflow_dispatch` on the default branch (`pr-number` and `head-sha` required, optional `pipeline-outcome` and `base-ref`) with per-PR non-canceling concurrency.
- Runs `melodic-software/ci-workflows/.github/workflows/verify-trigger.yml@main` gated on default branch, `AUTOMATION_LANES_ENABLED == 'true'`, and `AUTOMATION_LANES_REPO_ENABLED == 'true'`.
- Calls `melodic-software/ci-workflows/.github/workflows/merge-pull-request.yml@main` with least-privilege permissions (`contents: read`, `id-token: write`) and zero model secrets.
