# Interactive preview deploy caller

Opt-in, sync-managed thin caller workflow (`.github/workflows/on-preview-deploy.yml`) rendered from `renderPreviewDeploy` in [`distribution/render-opt-in-callers.mjs`](../../distribution/render-opt-in-callers.mjs) via [`distribution/render-workflow-callers.mjs`](../../distribution/render-workflow-callers.mjs) (verified in CI by `npm run lint:workflow-callers`) and defined in `distribution/sync-manifest.yml` (`preview-deploy-caller`).

## Ownership and delivery

| Manifest component | Source | Destination |
| --- | --- | --- |
| `preview-deploy-caller` | `components/preview-deploy/on-preview-deploy.yml` | `.github/workflows/on-preview-deploy.yml` |

## Opt-in modes

1. **Label-gated / on-demand (`preview-deploy-caller`):** Enroll a repository in `preview-deploy-caller` for zero-waste previews triggered only via `workflow_dispatch` (`lifecycle`, `project_name`, `build_dir`, `target_number` for an Issue or PR, `preview_alias`) or same-repo `pull_request` events (`labeled`, `synchronize`, `reopened`) carrying the `preview` label (fork PRs are blocked fail-closed).
2. **Repo-specific path-triggered / prebuilt artifact caller:** For repos that build a static prototype bundle first (for example on `paths: ['workshop/**']`), upload the built directory as a workflow artifact and call `melodic-software/ci-workflows/.github/workflows/release-deploy-preview.yml@main` directly with `options-json: '{"artifact-name":"<artifact>"}'` so the reusable workflow deploys the extracted artifact root without rebuilding.

## Lifecycle modes (`ephemeral` vs `persistent`)

- **`ephemeral` (default):** Publishes an aliased Version URL (`30`-day / `100`-version sliding retention) on the shared access-tier Worker pool (`melodic-previews-public`, `melodic-previews-shared`, or `melodic-previews-private`, auto-selected from repository visibility when `project_name` is empty) with repo-namespaced aliases.
- **`persistent`:** Publishes static assets (zero `main_module`, identical pre-upload content + machine-path scan) and creates a `100%` production deployment on a dedicated Worker so versions are never evicted under sliding retention. Permitted only on non-PR events (`workflow_dispatch`, `push`, `release`, `schedule`) and fails closed if `project_name` is omitted, targets any shared ephemeral pool (`melodic-previews-{public,shared,private}`), or passes `preview_alias`.

## Hosted static preview ($0) and visibility isolation

- Delegates to `melodic-software/ci-workflows/.github/workflows/release-deploy-preview.yml@main` (`actions.lock: []`) with provider `cloudflare-workers-assets`, `contents: read`, `issues: write`, `pull-requests: write`, and optional de-vendored secrets `PREVIEW_DEPLOY_TOKEN` and `PREVIEW_DEPLOY_ACCOUNT_ID`.
- When secrets are absent, the reusable workflow fails soft as `outcome=skipped-unconfigured` with zero CI failure and `$0` cost.
- Published previews attach a native GitHub PR Artifact or Issue Artifact named `preview-<project>.<alias>` (`preview-<project>` for `persistent`) to the target, and `automation-console` discovers it automatically. Manual runs need only `target_number`; the reusable workflow determines whether it is an Issue or a PR.
- Gate `melodic-previews-shared` and `melodic-previews-private` behind Cloudflare Zero Trust Access (Free tier).
