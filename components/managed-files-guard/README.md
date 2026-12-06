# managed-files-guard caller

Sync-managed thin callers for `melodic-software/ci-workflows/.github/actions/check-managed-files@main`, which resolves a repo's managed paths from `distribution/sync-manifest.yml` and fails PRs that hand-edit them ([ADR-0007](../../docs/adr/0007-keep-the-managed-file-seam-binary.md)). Rendered from one parameterized template in [`distribution/render-workflow-callers.mjs`](../../distribution/render-workflow-callers.mjs) so both files stay identical except `runs-on`, workflow `name:` ([workflow-files](../github-actions-conventions/README.md#workflow-files)), and header comments:

| Manifest component | Source | Destination | `runs-on` | Targets |
| --- | --- | --- | --- | --- |
| `managed-files-guard-caller` | `managed-files-guard.yml` | `.github/workflows/pr-check-managed-files-hosted.yml` | `ubuntu-24.04` | Public hosted targets |
| `managed-files-guard-fleet-caller` | `managed-files-guard-fleet.yml` | `.github/workflows/pr-check-managed-files.yml` | `melodic-ubuntu-24.04-x64` | Fleet-enrolled private targets |

Both emit check context `PR Check Managed Files`, carry no target overlap (enforced by tests), and keep `ci-workflows` and `claude-code-plugins` `locally-owned` (each runs the action directly in its own CI pipeline).

## Contract and operation

- **Advisory by default:** Not wired into `ci-status` unless a consumer promotes it in its own `ci-status` config. `melodic-standards-sync[bot]` PRs with the `standards-sync` label and `dependabot[bot]`-only PRs are exempted by the action.
- **No `paths` filter:** Triggers on default `pull_request` events so one byte-identical workflow ships to all targets and can be promoted to a required check without pending-check hangs. Unrelated PRs resolve managed paths via the zero-dependency [`distribution/dest-paths.json`](../../distribution/dest-paths.json) / [`distribution/dest-paths.mjs`](../../distribution/dest-paths.mjs) fast path without running `npm ci --prefix distribution`.
- **Refs and permissions:** Calls `ci-workflows/.github/actions/check-managed-files@main` (first-party actions float per [zizmor `unpinned-uses`](../zizmor/README.md)) with `standards-ref: main` so target roster/path changes stay live. Requires only `contents: read` and `pull-requests: read`; the action handles checkout internally so callers carry no third-party `actions/checkout` pin.
- **Rollback:** Move the target's component to `locally-owned` in `distribution/sync-manifest.yml`, then delete the workflow file downstream ([lifecycle](../../distribution/README.md#lifecycle)).
- **Verification:** [`managed-files-guard.test.sh`](managed-files-guard.test.sh) asserts triggers, permissions, canonical concurrency block, runner labels, manifest wiring, byte-exact materialization, and `actionlint` cleanliness.
