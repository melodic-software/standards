# Interactive preview deploy caller

Opt-in, sync-managed thin caller workflow (`.github/workflows/pr-deploy-preview.yml`) rendered from `renderPreviewDeploy` in [`distribution/render-workflow-callers.mjs`](../../distribution/render-workflow-callers.mjs) (verified in CI by `npm run lint:workflow-callers`) and defined in `distribution/sync-manifest.yml` (`preview-deploy-caller`; unenrolled by default so zero unsolicited sync PRs fire).

## Ownership and delivery

| Manifest component | Source | Destination |
| --- | --- | --- |
| `preview-deploy-caller` | `components/preview-deploy/pr-deploy-preview.yml` | `.github/workflows/pr-deploy-preview.yml` |

## Opt-in modes

1. **Label-gated / on-demand (`preview-deploy-caller`):** Enroll a repository in `preview-deploy-caller` for zero-waste previews triggered only via `workflow_dispatch` (`project_name`, `build_dir`, `pr_number`, `preview_label`) or same-repo `pull_request` events (`labeled`, `synchronize`, `reopened`) carrying the `preview` label (fork PRs are blocked fail-closed).
2. **Repo-specific path-triggered / prebuilt artifact caller:** For repos that build a static prototype bundle first (for example on `paths: ['workshop/**']`), upload the built directory as a workflow artifact and call `melodic-software/ci-workflows/.github/workflows/release-deploy-preview.yml@main` directly with `options-json: '{"artifact-name":"<artifact>"}'` so the reusable workflow deploys the extracted artifact root without rebuilding.

## Cloudflare Pages ($0) and Access setup

- Delegates to `melodic-software/ci-workflows/.github/workflows/release-deploy-preview.yml@main` (`actions.lock: []`) with `contents: read` and `pull-requests: write` and optional secrets `CLOUDFLARE_API_TOKEN` (Cloudflare Pages Direct Upload scope) and `CLOUDFLARE_ACCOUNT_ID`.
- When secrets are absent, the reusable workflow fails soft as `outcome=skipped-unconfigured` with zero CI failure and `$0` cost.
- Preview deployments publish to `*.pages.dev` (Cloudflare Pages Free tier: `$0`, unlimited preview bandwidth) and upsert a sticky `<!-- automation-preview:v1 ... -->` PR comment automatically discovered by `automation-console`. For private repositories or non-public prototypes, gate `*.<project>.pages.dev` behind Cloudflare Zero Trust Access (Free tier, up to 50 seats).
