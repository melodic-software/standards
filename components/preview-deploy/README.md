# Interactive preview deploy caller

Add the `preview` label to a pull request from the same repository to deploy its static site. After a successful deployment, the PR receives a native GitHub artifact that `automation-console` can discover.

For a manual run, set `target_number` to attach the preview to an issue or PR. Leave it blank to deploy without updating either.

## Set up previews

- Enroll the repository in `preview-deploy-caller` in the [sync manifest](../../distribution/sync-manifest.yml). The [generated caller](on-preview-deploy.yml) lists the inputs and secrets.
- Protect shared and private preview pools with Cloudflare Zero Trust Access.
- If your build produces an Actions artifact, call the [reusable workflow](https://github.com/melodic-software/ci-workflows/blob/main/.github/workflows/release-deploy-preview.yml) directly and supply its name in `options-json.artifact-name`.

## Maintain the caller

Edit [`renderPreviewDeploy`](../../distribution/render-opt-in-callers.mjs), run `node distribution/render-workflow-callers.mjs write`, then check for drift with `npm run lint:workflow-callers`.
