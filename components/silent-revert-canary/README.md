# Silent-revert canary callers

Sync-managed thin callers (`.github/workflows/post-merge-detect-silent-revert.yml`) rendered from `renderSilentRevertCanary` in [`distribution/render-workflow-callers.mjs`](../../distribution/render-workflow-callers.mjs) and distributed via `distribution/sync-manifest.yml` to invoke `melodic-software/ci-workflows/.github/workflows/post-merge-detect-silent-revert.yml`.

## Ownership and delivery

| Manifest component | Source | Effective destination | Runner | Ref |
| --- | --- | --- | --- | --- |
| `silent-revert-canary-caller` | `components/silent-revert-canary/post-merge-detect-silent-revert.yml` | `.github/workflows/post-merge-detect-silent-revert.yml` | `ubuntu-24.04` | `@main` |
| `silent-revert-canary-main-caller` | `components/silent-revert-canary/post-merge-detect-silent-revert-canary.yml` | `.github/workflows/post-merge-detect-silent-revert.yml` (via `dest-overrides`) | `ubuntu-24.04` | `@main` |
| `silent-revert-canary-fleet-caller` | `components/silent-revert-canary/post-merge-detect-silent-revert-fleet.yml` | `.github/workflows/post-merge-detect-silent-revert.yml` (via `dest-overrides`) | `PRIVATE_CI_RUNNER` | `@main` |

- Public non-canary repositories manage `silent-revert-canary-caller` (`@main`); `pr-pipeline-sandbox` manages `silent-revert-canary-main-caller` (`@main`).
- Private active repositories manage `silent-revert-canary-fleet-caller` (`@main`) routed by the [private runner variables](../runner-policy/README.md#naming-the-managed-fleet-label-directly) (read-only `contents: read`, zero hosted exceptions needed).
- `melodic-software/ci-workflows` marks `silent-revert-canary-caller` as `locally-owned` because it hosts `.github/workflows/post-merge-detect-silent-revert.yml` itself.
- `melodic-software/claude-code-plugins` marks `silent-revert-canary-caller` as `locally-owned` because its caller passes repo-local `test-script-path` and enables known-incident replay and restoration checks.
- `control-hub` and `knowledge-corpus` stay unenrolled.

## Contract

- Triggers on `push` to `main` and `workflow_dispatch`.
- Gates execution on `AUTOMATION_LANES_ENABLED == 'true'` and `AUTOMATION_LANES_REPO_ENABLED == 'true'`.
- Read-only (`contents: read`), zero secrets (`allowedSecrets: {}`), non-canceling per-branch concurrency.
