# PR check contract caller

Sync-managed thin caller for `melodic-software/ci-workflows`'s `.github/actions/pr-require-checks/check-pr-contract` action, enforcing pull-request title, body, draft, and hold-label conventions across repositories.

## Ownership and delivery

Rendered from [`distribution/render-workflow-callers.mjs`](../../distribution/render-workflow-callers.mjs) (verified in CI by `npm run lint:workflow-callers`):

| Manifest component | Source | Destination |
| --- | --- | --- |
| `pr-check-contract-caller` | `pr-check-contract.yml` | `.github/workflows/pr-check-contract.yml` |
| `pr-check-contract-hosted-caller` | `pr-check-contract-hosted.yml` | `.github/workflows/pr-check-contract.yml`, mapped with `dest-overrides` |

- The hosted caller differs only in its runner role, `HOSTED_LIGHT` instead of `LIGHT`. It is for the trust roots (`azure-iac`, `github-iac`, `provisioning`), which the spillover runner App cannot reach. A repository gets one of the two. [`runner-policy-distribution-callers.test.mjs`](../runner-policy/runner-policy-distribution-callers.test.mjs) fails when a trust root receives a job on a spillover role.
- `melodic-software/standards` carries the byte-exact copy at the same destination.
- The `locally-owned` entries for `pr-check-contract-caller` in [`distribution/sync-manifest.yml`](../../distribution/sync-manifest.yml) name the repositories that opt out, each with its `reason`.

## Configuration

Static inputs (`draft`, `exempt-authors`, `enforce-hold-label`, `options-json`) are omitted from the caller. `check-pr-contract` reads `checks.prContract` from the base branch's `automation.json` over the GitHub Contents API, keeping every repository's workflow file identical.

## Reusable-workflow thin-caller template

When the caller moves to `melodic-software/ci-workflows/.github/workflows/pr-check-contract-reusable.yml`, it collapses to a single `jobs.<id>.uses` call so its `.github/workflows/actions.lock` entry becomes `[]` while preserving all `pull_request` activity types:

```yaml
jobs:
  pr-check-contract:
    name: PR Check Contract
    permissions:
      contents: read
      pull-requests: write
    cache-mode: none
    uses: melodic-software/ci-workflows/.github/workflows/pr-check-contract-reusable.yml@main
```
