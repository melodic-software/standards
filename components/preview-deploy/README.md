# Interactive preview deploy caller

Opt-in, sync-managed thin caller workflow (`.github/workflows/on-preview-deploy.yml`) rendered from `renderPreviewDeploy` in [`distribution/render-opt-in-callers.mjs`](../../distribution/render-opt-in-callers.mjs) via [`distribution/render-workflow-callers.mjs`](../../distribution/render-workflow-callers.mjs) (verified in CI by `npm run lint:workflow-callers`) and defined in `distribution/sync-manifest.yml` (`preview-deploy-caller`; unenrolled by default so zero unsolicited sync PRs fire).

## Ownership and delivery

| Manifest component | Source | Destination |
| --- | --- | --- |
| `preview-deploy-caller` | `components/preview-deploy/on-preview-deploy.yml` | `.github/workflows/on-preview-deploy.yml` |

## Opt-in modes

1. **Label-gated / on-demand (`preview-deploy-caller`):** Enroll a repository in `preview-deploy-caller` for zero-waste previews triggered only via `workflow_dispatch` (`project_name`, `build_dir`, `target_number` for an Issue or PR, `preview_alias`) or same-repo `pull_request` events (`labeled`, `synchronize`, `reopened`) carrying the `preview` label (fork PRs are blocked fail-closed).
2. **Repo-specific path-triggered / prebuilt artifact caller:** For repos that build a static prototype bundle first (for example on `paths: ['workshop/**']`), upload the built directory as a workflow artifact and call `melodic-software/ci-workflows/.github/workflows/release-deploy-preview.yml@main` directly with `options-json: '{"artifact-name":"<artifact>"}'` so the reusable workflow deploys the extracted artifact root without rebuilding.

## Hosted static preview ($0) and visibility isolation

- Delegates to `melodic-software/ci-workflows/.github/workflows/release-deploy-preview.yml@main` (`actions.lock: []`) with provider `cloudflare-workers-assets`, `contents: read`, `issues: write`, `pull-requests: write`, and optional de-vendored secrets `PREVIEW_DEPLOY_TOKEN` and `PREVIEW_DEPLOY_ACCOUNT_ID`.
- When secrets are absent, the reusable workflow fails soft as `outcome=skipped-unconfigured` with zero CI failure and `$0` cost.
- Leaving `project_name` empty auto-selects the shared visibility-scoped static-assets Worker (`melodic-previews-public` for public repos, `melodic-previews-private` for private/internal repos) with repo-namespaced aliases and pre-upload content scanning (`X-Robots-Tag: noindex`, zero billable Worker CPU, `$0` static bandwidth).
- Published previews upsert a sticky `<!-- automation-preview:v1 ... -->` comment on the target Issue or PR, automatically discovered by `automation-console`. Gate `melodic-previews-private` behind Cloudflare Zero Trust Access (Free tier) for private repositories.
