# PR check contract caller

Sync-managed thin caller for `melodic-software/ci-workflows`'s `.github/actions/pr-require-checks/check-pr-contract` action, enforcing pull-request title, body, draft, and hold-label conventions across repositories.

## Ownership and delivery

Rendered from [`distribution/render-workflow-callers.mjs`](../../distribution/render-workflow-callers.mjs) (verified in CI by `npm run lint:workflow-callers`):

| Manifest component | Source | Destination |
| --- | --- | --- |
| `pr-check-contract-caller` | `pr-check-contract.yml` | `.github/workflows/pr-check-contract.yml` |

- `melodic-software/standards` carries the byte-exact copy at the same destination.
- `melodic-software/ci-workflows` marks `pr-check-contract-caller` as `locally-owned` because it calls its local action via `./`.

## Configuration

Static inputs (`draft`, `exempt-authors`, `enforce-hold-label`, `options-json`) are omitted from the caller. `check-pr-contract` reads `checks.prContract` from the base branch's `automation.json` over the GitHub Contents API, keeping every repository's workflow file identical.
