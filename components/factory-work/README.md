# factory-work caller

Sync-managed thin caller for the Factory Work reusable workflows in `melodic-software/ci-workflows`:

- Gate job `verify-trigger` calls `melodic-software/ci-workflows/.github/workflows/_factory-gate.yml@main` under read-only permissions (`actions: read`, `contents: read`, `issues: read`).
- Work job `factory-work` (`needs: [verify-trigger]`) calls `melodic-software/ci-workflows/.github/workflows/factory-work.yml@main` on `ubuntu-24.04`.

| Manifest component | Source | Destination | `with.runner` | Scope |
| --- | --- | --- | --- | --- |
| `factory-work-caller` | `factory-work.yml` | `.github/workflows/factory-work.yml` | `ubuntu-24.04` | Opt-in public targets only |

Under the `$0` private-repository hosted-runner billing policy ([runner-policy](../runner-policy/README.md)), `factory-work-caller` must never be pushed to private repositories (`medley`, `dotfiles`, or other private targets). Public repositories adopt it opt-in after `github-iac` enables `UsesLanesBroker: true` and `FACTORY_LANES_REPO_ENABLED=true`.

## Admission evidence

Per [component lifecycle](../../docs/component-lifecycle.md#admission-evidence):

- **Live consumers**: Opt-in component for public Factory Work adopters (`melodic-software/ci-workflows` hosts the reusable `.github/workflows/factory-work.yml` itself and stays `locally-owned`; `melodic-software/claude-code-plugins` keeps its pre-existing local `factory-work.yml` under `locally-owned` until migrated). Zero private repositories manage or receive this caller.
- **Owner and outcome**: Owned by the `standards` maintainers; `ci-workflows` maintainers own `_factory-gate.yml` and `factory-work.yml`. Problem: scaling autonomous issue implementation beyond `claude-code-plugins` requires one vetted, fail-closed gate + caller pair instead of hand-copied workflows (`melodic-software/control-hub#45`). Acceptance: opt-in public targets receive byte-exact caller bytes from `standards-sync`. Rollback: move `factory-work-caller` to `locally-owned` or omit from `managed` ([lifecycle](../../distribution/README.md#lifecycle)).
- **Delivery boundary**: Exact materialization of the thin caller; trigger verification, slot allocation, and OIDC token minting remain in `ci-workflows` `@main` and `github-iac`/`azure-iac`.
- **Alternatives and overlap**: Keeping copy-pasted callers per repo caused trigger/concurrency drift; distributing one canonical thin caller eliminates per-repo gate divergence and uses `workflow_run` / `issues.field_added` / `workflow_dispatch` guards.
- **Operational fit**: Gates every trigger behind `vars.FACTORY_LANES_ENABLED`, `vars.FACTORY_LANES_REPO_ENABLED`, and `_factory-gate.yml`; passes OAuth subscription secrets only (no API keys); isolates untrusted `workflow_run` concurrency groups and sets `cancel-in-progress: false` so active WIP branches are not aborted mid-run.
- **Upstream health**: First-party workflows in `melodic-software/ci-workflows`; no third-party dependencies added.
- **Legal and security fit**: First-party YAML under repository license, governed by `components/runner-policy/policy.json` contracts (`_factory-gate.yml` and `factory-work.yml`), audited by zizmor in `pr-audit-workflows`.
- **Update path**: Reusable refs float at `@main` per org policy; caller updates land in one PR here and fan out via `standards-sync`.
- **Verification**: [`factory-work.test.sh`](factory-work.test.sh) asserts parsed YAML shape, permissions, triggers, OAuth-only secrets, manifest scoping (zero private targets), opt-in materialization, and `actionlint` cleanliness; `runner-policy-distribution-callers.test.mjs` proves public admission and private rejection.
