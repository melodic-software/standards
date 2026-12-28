# PR unblock caller

[Caller](on-pull-request-unblock.yml) · [Renderer](../../distribution/render-workflow-callers.mjs) · [Ownership](../../distribution/sync-manifest.yml) · [Shared workflow](https://github.com/melodic-software/ci-workflows/blob/main/.github/workflows/unblock-pull-request.yml)

## Contract

Keep `main` eligible. [GitHub starts the review on the default branch](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows#workflow_run), so ignoring `main` would hide failed reviews from auto-fix.

Sync delivers the caller. The repository controls whether it may push fixes through its [automation configuration](https://github.com/melodic-software/ci-workflows/blob/main/schemas/v1/automation.schema.json), its [lane switches](../configuration-switches/switches.json) and the token broker.
