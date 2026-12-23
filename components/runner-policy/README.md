# GitHub Actions runner policy

YAML-parsed contract enforcing GitHub Actions runner routing, reusable workflow contracts, permissions, secrets, and credential-action grants across Melodic Software repositories. Not synced: consumers run it from a checkout of `standards` (`STANDARDS_PATH`).

- [`policy.json`](policy.json) / [`policy.schema.json`](policy.schema.json): central approved runner labels, reusable workflow contracts, exception reasons, and credential actions.
- [`repository-policy.schema.json`](repository-policy.schema.json): consumer `.github/runner-policy.json` schema.
- [`policy-input.mjs`](policy-input.mjs): shared strict JSON/Ajv helpers (also imported by `concurrency-policy`, `dependabot-policy`, and `pr-convention-policy`).
- [`THREAT-MODEL.md`](THREAT-MODEL.md): trust boundaries, fail-closed guarantees, and security review triggers.

## Usage

```sh
npm ci --prefix "$STANDARDS_PATH/components/runner-policy"
CI_REPOSITORY_VISIBILITY=public GITHUB_REPOSITORY=owner/repository \
  node "$STANDARDS_PATH/components/runner-policy/runner-policy.mjs" --root .
```

Pass `CI_REPOSITORY_VISIBILITY: ${{ github.event.repository.visibility }}` in CI so checked-in inventory cannot forge repository visibility; GitHub's `GITHUB_REPOSITORY` serves as the trusted owner-mismatch tripwire.

- **A repo with nothing to declare** may omit `.github/runner-policy.json` when `CI_REPOSITORY_VISIBILITY` is set. A public repo then counts as `{ visibility: "public", selfHostedCi: false, exceptions: {} }`. A `private` or `internal` repo counts as `selfHostedCi: true` with no exception and no grant of its own, the strictest case: every job runs on the fleet with read-only permissions, except an unedited synced caller in [`syncedCallerGrants`](#exceptions-permissions-and-localroutinggrants). Without visibility evidence, or with an explicit `--config`, an absent file fails closed.
- **Non-public (`private` and `internal`) repos that need an entry** keep the file. Enrolled non-public repos set `visibility: "private"` or `"internal"`, `selfHostedCi: true`, and declare exact `exceptions` / `localRoutingGrants` / `requiredReusableCallInputs`. Hosted-only repos set `selfHostedCi: false` and `exceptions: {}` (any unconsumed entry fails as `exception-inventory-drift`).
- **macOS labels** are public-only (`private-macos-runner` on non-public `private` and `internal` repos regardless of exceptions).
- **`ubuntu-latest`**, raw `self-hosted`, unreviewed managed labels, unknown literals, and unapproved expression/variable indirection are forbidden.

## Naming the managed fleet label directly

Enrolled non-public repos (`visibility: "private"` or `"internal"`, `selfHostedCi: true`) route to the fleet by naming an exact label from `approvedManagedRunnerLabels` in `runs-on:` or an approved reusable call's canonical `runner` input (`managed-literal`).

`approvedManagedRunnerExpressions` lists the only expressions admitted as that label. Each reads one organization Actions variable and falls back to the fleet label when the variable is unset, so one variable value moves every private repository between the fleet and GitHub-hosted runners:

| Jobs | Expression |
| --- | --- |
| Normal | `${{ vars.PRIVATE_CI_RUNNER \|\| 'melodic-ubuntu-24.04-x64' }}` |
| Short control (at most 15 minutes, no Docker) | `${{ vars.PRIVATE_CI_CONTROL_RUNNER \|\| 'melodic-ubuntu-24.04-x64' }}` |
| AI review agent | `${{ vars.PRIVATE_CI_REVIEW_RUNNER \|\| 'melodic-review-ubuntu-24.04-x64' }}` |

The match is on the exact text, and every fleet-label rule below applies to an expression unchanged, whatever the variable's value.

- Admission uses exact membership in `approvedManagedRunnerLabels` (never unanchored `managedLabelPatterns`, which exist only for `raw-self-hosted-label` detection).
- Using a managed label on a public repo fails with `public-self-hosted-routing`; on a `selfHostedCi: false` non-public (`private` or `internal`) repo it fails with `self-hosted-routing-disabled`.
- Managed literals and expressions have no automatic hosted fallback: if no fleet runner is online, jobs queue (alerted operationally). Jobs that cannot wait on the fleet must use a hosted label with a reviewed exception.

## Reusable workflow contracts

Every cross-repository reusable workflow requires an entry in `policy.json#approvedReusableWorkflowContracts` keyed by bare path (`owner/repo/.github/workflows/<file>.yml`). First-party `melodic-software/ci-workflows/` paths match at `@main`, `@stable`, or an `approvedShas` 40-hex SHA; all other repos require an `approvedShas` 40-hex SHA. `secrets: inherit`, undeclared inputs, unknown/missing secrets, and alternate secret expressions fail closed.

- **`runner-input` contracts:** Declare the canonical runner input, `allowedInputs`, exact `allowedSecrets` map(s) (`allowedSecretsMode: "switchover"` by default for temporary cutovers with `allowedSecretsUntil`, or `"alternatives"` for permanent multi-mode secrets such as OAuth + BYO `AGENT_CREDENTIAL` where `allowedSecretsUntil` is forbidden), optional `runnerInputDefault` (must appear in `fallbackLabelAllowlist`), optional `fixedRunsOn` (hosted labels inside the reusable that require a caller hosted exception on enrolled private repos), optional `minimumCallerPermissions` (`read`-only floor), and optional `allowedCallerPermissions` (exact write-capable ceiling while routing to the managed fleet; fixed hosted calls get no waiver and need `privileged-control-plane` or `publication`). Contracts with `allowedCallerPermissions` map `NAME: ${{ secrets.NAME }}`, or `NAME: ${{ secrets.<ROLE>_NAME }}` when declaring a literal `role` (or `roleDefault: true`) or `roles` allowlist.
- **Hosted control-plane labels:** Approved hosted labels (`ubuntu-24.04`, `ubuntu-24.04-arm`, `ubuntu-slim`, `windows-2025`, `macos-26`) pass validation directly; short `control-runner` jobs on non-public (`private` and `internal`) repos use `ubuntu-24.04` or `ubuntu-slim` under a `privileged-control-plane` exception.
- **`hosted-only` contracts:** Record the called workflow's hosted labels and reject extra caller inputs. Optional `minimumCallerPermissions` (`read`-only floor), as for `runner-input`.
- **Repository-local reusable calls (`./.github/workflows/<file>.yml` or `$/.github/workflows/<file>.yml`):** Resolved directly from checked-in regular files (traversal, symlinks, recursion, missing/extra inputs/secrets fail closed). Reusable definitions using `runs-on: ${{ inputs.runner }}` must trigger exclusively on `workflow_call` with `runner` either `required: true` (no default) or optional with a `fallbackLabelAllowlist` default. Permission inheritance is followed recursively to each called job.
- **`requiredReusableCallInputs`:** Optional per-repo inventory keyed by `<workflow path>#<job id>` requiring presence of specific `with:` keys (e.g., `skip-actors`); unused entries fail as `required-reusable-call-input-drift`.
- **Hosted matrix expressions:** Only `hostedMatrixExpressions` (`matrix.os` / `matrix.runner` / `matrix.partition.runner`) over a static array of approved hosted labels or objects (no `include`/`exclude`); set `[]` to disable.
- **`pin-provenance-drift`:** Trailing comments on 40-hex `uses:` pins (including nested `parallel:` steps) that look like a short/full SHA must match a prefix of the pinned SHA.

> [!WARNING]
> `sync-standards` (invoked by `maintenance-sync-standards.yml`) mints a per-target App token that can write `.github/workflows/` and arms auto-merge when `automerge: true`. Review any new `.github/workflows/` sync-manifest mapping carefully (`ci-workflows` is itself a target).

## Contract revision lockstep

Changes inside `ci-workflows` that preserve caller inputs, secrets, permissions, and routing need no `standards` PR. Surface changes follow lockstep order:

1. **New input:** Add to `policy.json` first before callers pass it.
2. **Removed/renamed input:** Remove from all callers (verified via org-wide search) -> remove from `policy.json` -> remove from reusable.
3. **Secrets or `allowedCallerPermissions` change:** For temporary cutovers, list both maps in `policy.json` with a UTC `YYYY-MM-DD` `allowedSecretsUntil` / `allowedCallerPermissionsUntil` deadline (<=90 days; fails closed after expiry; forbidden on single-entry lists), migrate all callers, then remove the old map and date. Permanent multi-mode secret contracts use `"allowedSecretsMode": "alternatives"` and forbid `allowedSecretsUntil`. Dropping a write waiver entirely is a direct cutover.
4. **New reusable path:** Add contract entry before first caller lands.
5. **Fleet relabel:** Coordinate `approvedManagedRunnerLabels`, `managedLabelPatterns`, all caller workflows, and `provisioning` scale-set labels together.

## Exceptions, permissions, and `localRoutingGrants`

- **Hosted `exceptions`** (`<workflow path>#<job id>` with allowlisted `reason` + `justification`): Required on enrolled non-public (`private` and `internal`) repos for hosted jobs (`windows`, `job-container`, `service-container`, `docker-socket`, `privileged-control-plane`, `publication`, `dependabot`). Jobs with `container` require `job-container` (overrides `services`); `services` alone requires `service-container`. A hosted job whose only write scope is `packages` (and no other privileged surface) uses `publication`. Extra/unused entries fail as `exception-inventory-drift`.
- **Effective `GITHUB_TOKEN` permissions:** Directly fleet-routed jobs must explicitly declare `read-all`, `{}`, or a read/none-only mapping (omitted permissions fail closed). Write scopes, `id-token: write`, deployment environments, user secrets, and `localCredentialActions` require hosted execution + exception unless pinned by a `localRoutingGrants` entry (or, for permissions only, a `syncedCallerGrants` entry). Without a grant, only exact `${{ secrets.GITHUB_TOKEN }}` / `${{ github.token }}` in step `env`/`with` under read-only or `publication`-only permissions is admitted.
- **`localRoutingGrants`** (`<workflow path>#<job id>` + `justification`, direct fleet-routed jobs only—never reusable callers or containers):
  - `permissions`: exact effective `GITHUB_TOKEN` scope map (no shorthands or omissions).
  - `environment` (optional): exact plain-string deployment environment name (no expressions).
  - `secrets` (optional): exact secret names used only as complete `${{ secrets.NAME }}` values in job `env` or step `env`/`with` (never `GITHUB_TOKEN`, workflow env, `run:`, or `if:`).
  - `credentialActions` (optional): exact `owner/action@ref` entries from `localCredentialActions` (40-hex SHA, `@main` for `melodic-software`, or `vN`/`vN.N`/`vN.N.N` for official vendors). When `.github/workflows/actions.lock` exists, non-SHA refs must match a full-SHA lock entry (`sha1-`/`sha256-`) with matching `ref`.
  - Unconsumed grants or unexercised secret/credential allowances fail as `local-routing-grant-drift`; keys cannot carry both an exception and a grant.

- **`policy.json#syncedCallerGrants`** (same key, plus `sha256`): the grant for a caller that `standards` itself distributes, so its consumers need no `localRoutingGrants` entry. It applies only while the whole workflow file has a listed `sha256`; an edited, renamed or extra workflow gets nothing. A repository's own entry for the same key wins. When the source changes, add the new hash and keep the old one until every private target has synced, because an unlisted copy fails there.

References: GitHub Docs on [choosing runners][1], [GitHub-hosted runners][10], [reusable workflows][2], [self-hosted security][3], [token contexts][4], [reusable permissions][5], [status-check functions][6], [default token permissions][7], [reusable inputs/secrets][9], and [JSON Schema Draft 2020-12][8].

[1]: https://docs.github.com/en/actions/how-tos/write-workflows/choose-where-workflows-run/choose-the-runner-for-a-job
[2]: https://docs.github.com/en/actions/how-tos/sharing-automations/reuse-workflows
[3]: https://docs.github.com/en/actions/reference/security/secure-use
[4]: https://docs.github.com/en/actions/reference/workflows-and-actions/contexts#github-context
[5]: https://docs.github.com/en/actions/reference/workflows-and-actions/reusing-workflow-configurations#supported-keywords-for-jobs-that-call-a-reusable-workflow
[6]: https://docs.github.com/en/actions/reference/evaluate-expressions-in-workflows-and-actions#status-check-functions
[7]: https://docs.github.com/en/repositories/managing-your-repositorys-settings-and-features/enabling-features-for-your-repository/managing-github-actions-settings-for-a-repository#setting-the-permissions-of-the-github_token-for-your-repository
[8]: https://json-schema.org/draft/2020-12/json-schema-validation#section-6.4.2
[9]: https://docs.github.com/en/actions/how-tos/reuse-automations/reuse-workflows#using-inputs-and-secrets-in-a-reusable-workflow
[10]: https://docs.github.com/en/actions/reference/runners/github-hosted-runners
