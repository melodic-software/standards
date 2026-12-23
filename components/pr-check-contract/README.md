# PR check contract callers

Sync-managed thin callers for `melodic-software/ci-workflows`'s `.github/actions/pr-require-checks/check-pr-contract` action, enforcing pull-request title, body, draft, and hold-label conventions across repositories. Every caller tracks `@main`.

## Ownership and delivery

Three files rendered from one parameterized template in [`distribution/render-workflow-callers.mjs`](../../distribution/render-workflow-callers.mjs) (verified in CI by `npm run lint:workflow-callers`):

| Manifest component | Source | Effective destination | `runs-on` | Ref |
| --- | --- | --- | --- | --- |
| `pr-check-contract-caller` | `pr-check-contract.yml` | `.github/workflows/pr-check-contract.yml` | `ubuntu-slim` | `@main` |
| `pr-check-contract-fleet-caller` | `pr-check-contract-fleet.yml` | `.github/workflows/pr-check-contract.yml` (via `dest-overrides`) | `PRIVATE_CI_CONTROL_RUNNER` | `@main` |
| *(repo-local)* | `.github/workflows/pr-check-contract.yml` | `melodic-software/standards` | `ubuntu-slim` | `@main` |

- `melodic-software/standards` renders its own `.github/workflows/pr-check-contract.yml` from the same template pinned to `@main`.
- `melodic-software/ci-workflows` marks `pr-check-contract-caller` as `locally-owned` because it calls its local action via `./`.
- The fleet caller reads the [private runner variables](../runner-policy/README.md#naming-the-managed-fleet-label-directly).
- Fleet targets map `pr-check-contract-fleet-caller` to `.github/workflows/pr-check-contract.yml` via `dest-overrides`. The grant for this exact file (`contents: read`, `pull-requests: write`) is in [`policy.json#syncedCallerGrants`](../runner-policy/README.md#exceptions-permissions-and-localroutinggrants), so they declare none. A change to the file needs its new hash there.

## Configuration

Static inputs (`draft`, `exempt-authors`, `enforce-hold-label`, `options-json`) are omitted from the callers. `check-pr-contract` reads `checks.prContract` from the base branch's `automation.json` over the GitHub Contents API, keeping every repository's workflow file identical.
