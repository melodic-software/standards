# Workflow contracts

Checks what a workflow passes to a reusable workflow (inputs, secrets, permissions and the ref it pins) and which inputs and outputs of the shared `ci-workflows` actions it uses. Not synced: consumers run it from a checkout of `standards` (`STANDARDS_PATH`).

Which machine a job may name is a separate rule with a separate owner: `check-runner-roles` in `ci-workflows`, which runs in every repository's Core Checks. See [Runner selection](../../standards/engineering/github-actions-workflows.md#runner-selection).

- [`policy.json`](policy.json) / [`policy.schema.json`](policy.schema.json): the reviewed contract of each reusable workflow and shared action.
- [`policy-input.mjs`](policy-input.mjs): shared strict JSON/Ajv helpers (also imported by `concurrency-policy`, `dependabot-policy`, and the fleet audit in `.github/capabilities/fleet-audit`).
- [`external-uses.mts`](external-uses.mts): lists the actions and reusable workflows of other repositories that a checkout calls, for the fleet audit.
- [`THREAT-MODEL.md`](THREAT-MODEL.md): trust boundaries, fail-closed guarantees, and security review triggers.

## Usage

```sh
npm ci --prefix "$STANDARDS_PATH/components/workflow-contracts"
node "$STANDARDS_PATH/components/workflow-contracts/workflow-contracts.mjs" --root .
```

`--json` prints `{ findings, ok }`. The exit code is 0 for no findings, 1 for findings and 2 for a broken policy.

## Reusable workflow contracts

Every cross-repository reusable workflow requires an entry in `policy.json#approvedReusableWorkflowContracts` keyed by bare path (`owner/repo/.github/workflows/<file>.yml`). First-party `melodic-software/ci-workflows/` paths match at `@v1` or a full-length commit SHA in `approvedShas`; all other repos require a full-length commit SHA in `approvedShas`. A call that breaks its contract fails as `reusable-workflow-contract`.

- **`allowedInputs`:** the only inputs a caller may pass. A caller may omit any of them; the workflow itself says which are required.
- **`allowedSecrets`:** the exact map, or a list of maps. `secrets: inherit`, a missing or extra secret, and any other expression fail. Two maps are temporary (`allowedSecretsMode: "parallel-change"`, the default, with `allowedSecretsUntil`) or permanent (`"alternatives"`, for example OAuth or a bring-your-own `AGENT_CREDENTIAL`, with no date).
- **`allowedCallerPermissions`:** the exact permission map, for a workflow that writes. Its secrets map `NAME: ${{ secrets.NAME }}`, or `NAME: ${{ secrets.<ROLE>_NAME }}` when the contract declares a literal `role` (or `roleDefault: true`) or a `roles` allowlist.
- **`minimumCallerPermissions`:** a `read`-only floor.
- A contract without `allowedCallerPermissions` lists no write, so a caller that grants `write-all` or any `write` scope fails.
- **Repository-local calls (`./.github/workflows/<file>.yml` or `$/.github/workflows/<file>.yml`):** [actionlint](../actionlint/README.md) compares them with the inputs, secrets and permissions that the called file declares, and zizmor reports `secrets: inherit` ([`secrets-inherit`](https://docs.zizmor.sh/audits/#secrets-inherit)).
- **`pin-comment-mismatch`:** a trailing comment on a `uses:` pinned to a full-length commit SHA (including nested `parallel:` steps) that looks like a short or full SHA must match a prefix of the pinned SHA.

## Shared action contracts

`policy.json#approvedActionContracts` lists each `ci-workflows` action that some repository calls at `@v1`, with the inputs its callers pass (`allowedInputs`) and the outputs they read (`allowedOutputs`). A call at `@main`, which [`require-sha-pins`](../policy-ratchets/README.md#rules) refuses, is checked too. `ci-workflows` cannot read private callers, so it treats this list as one more caller and refuses a change that would break it. A call that the list does not cover fails as `action-contract`, in a workflow and in the repository's own `.github/actions/**/action.yml`.

- The list is public: write no repository name in it. An entry says only that some repository uses that name.
- Whether an input is required stays in the action. A call pinned to a commit is not checked, because a later change does not reach it.
- An action file that cannot be parsed, or a symlink under `.github/actions`, fails as `action-parse`.

> [!WARNING]
> `sync-standards` (invoked by `maintenance-sync-standards.yml`) mints a per-target App token that can write `.github/workflows/` and arms auto-merge when `automerge: true`. Review any new `.github/workflows/` sync-manifest mapping carefully (`ci-workflows` is itself a target).

## Contract changes

Changes inside `ci-workflows` that preserve caller inputs, secrets, and permissions need no `standards` PR. A job's runner role is such a change. Surface changes follow this order:

1. **New input:** Add to `policy.json` first before callers pass it.
2. **Removed/renamed input:** Remove from all callers (verified via org-wide search) -> remove from `policy.json` -> remove from reusable.
3. **Secrets or `allowedCallerPermissions` change:** For a parallel change, list both maps in `policy.json` with a UTC `YYYY-MM-DD` `allowedSecretsUntil` / `allowedCallerPermissionsUntil` deadline (<=90 days; fails closed after expiry; forbidden on single-entry lists), migrate all callers, then remove the old map and date. Permanent multi-mode secret contracts use `"allowedSecretsMode": "alternatives"` and forbid `allowedSecretsUntil`. Dropping a write waiver entirely needs no parallel change.
4. **New reusable path or shared action:** Add contract entry before first caller lands.

Steps 1, 2 and 4 hold for shared actions and their outputs too.

References: GitHub Docs on [reusable workflows][1], [reusable permissions][2], [reusable inputs and secrets][3], [secure use][4], and [JSON Schema Draft 2020-12][5].

[1]: https://docs.github.com/en/actions/how-tos/sharing-automations/reuse-workflows
[2]: https://docs.github.com/en/actions/reference/workflows-and-actions/reusing-workflow-configurations#supported-keywords-for-jobs-that-call-a-reusable-workflow
[3]: https://docs.github.com/en/actions/how-tos/reuse-automations/reuse-workflows#using-inputs-and-secrets-in-a-reusable-workflow
[4]: https://docs.github.com/en/actions/reference/security/secure-use
[5]: https://json-schema.org/draft/2020-12/json-schema-validation#section-6.4.2
