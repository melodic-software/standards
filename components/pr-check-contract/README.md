# PR check contract callers

Sync-managed thin callers for `melodic-software/ci-workflows`'s
`.github/actions/pr-require-checks/check-pr-contract@main` action, enforcing
pull-request title, body, draft, and hold-label conventions across repositories.

## Ownership and delivery

Two files, one per `runner-policy` inventory, rendered from one parameterized
template in [`distribution/render-workflow-callers.mjs`](../../distribution/render-workflow-callers.mjs)
(verified in CI by `npm run lint:workflow-callers`):

| Manifest component | Source | Effective destination | `runs-on` |
| --- | --- | --- | --- |
| `pr-check-contract-caller` | `pr-check-contract.yml` | `.github/workflows/pr-check-contract.yml` | `ubuntu-slim` |
| `pr-check-contract-fleet-caller` | `pr-check-contract-fleet.yml` | `.github/workflows/pr-check-contract.yml` (via `dest-overrides`) | `melodic-ubuntu-24.04-x64` |

- `melodic-software/standards` carries the byte-exact copy of
  `pr-check-contract.yml` at `.github/workflows/pr-check-contract.yml`.
- `melodic-software/ci-workflows` marks `pr-check-contract-caller` as
  `locally-owned` because it calls its local action via `./`.
- Fleet targets map `pr-check-contract-fleet-caller` to
  `.github/workflows/pr-check-contract.yml` via `dest-overrides` and declare a
  matching `localRoutingGrants` entry (`contents: read`, `pull-requests: write`)
  in `.github/runner-policy.json`.

## Configuration

Static inputs (`draft`, `exempt-authors`, `enforce-hold-label`, `options-json`)
are omitted from the callers. `check-pr-contract@main` reads `checks.prContract`
from the base branch's `automation.json` over the GitHub Contents API, keeping
every repository's workflow file identical.
