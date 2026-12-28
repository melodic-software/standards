# Runner-policy threat model

This model covers the read-only analyzer in
[`runner-policy.mjs`](runner-policy.mjs), the strict JSON input helpers it
imports from [`policy-input.mjs`](policy-input.mjs), its central policy and
schema, and the workflow and action files it evaluates. The GitHub Actions
control plane, the reusable workflows in `ci-workflows`, and the runners are external systems.

Which runner a job may name, and which credentials a job may hold on it, is
outside this model. `check-runner-roles` in `ci-workflows` owns that rule.

The model follows the [component threat-model contract](../../docs/component-lifecycle.md#threat-model).

## Security objectives and assets

- A caller hands a reusable workflow only the inputs, secrets and permissions
  that standards reviewed for that workflow.
- A caller runs only reviewed workflow paths, at a ref the contract admits.
- Contracts cannot be widened through YAML ambiguity or local indirection.
- Policy findings fail the CI gate clearly without modifying the repository or
  workflow files.

The protected assets are repository and organization credentials, the
`GITHUB_TOKEN` permission boundary, reviewed workflow identities, and CI
availability.

## Actors and trust boundaries

- A pull-request contributor may control workflow YAML, local reusable
  workflows, action inputs and scripts.
- A compromised action or reusable workflow may attempt to obtain credentials.
- Standards maintainers review central policy, schema, and reusable-workflow
  contracts.
- `melodic-software/ci-workflows` maintainers change the first-party reusable
  workflows that callers at `@main` run on their next event, and callers at
  `@v1` after a canary run passes. That repository's review, branch protection
  and tag ruleset, not this analyzer, govern what both refs contain.

Checked-in `.github/workflows/*.yml` and `.github/actions/**/action.yml` files
are untrusted subjects of the audit. The central policy and schema are trusted
only at their reviewed Git revision.

## Data flow

1. The caller selects a repository root and, in tests, another central policy.
2. The pinned YAML parser preflights the raw central policy and its schema with
   unique object members required; `JSON.parse` remains the JSON syntax and
   runtime-value authority. Ajv then validates the policy against a strict Draft
   2020-12 schema, and the runtime validates cross-record invariants that schema
   cannot express.
3. The analyzer indexes regular top-level workflow YAML files (and, when
   present, `.github/workflows/actions.lock`) and the repository's own action
   files, rejects symlinks, and parses with aliases and merge keys disabled,
   strict parsing, and unique keys required.
4. Each cross-repository reusable call is matched to the contract keyed by its
   workflow path. The ref must be `main` or `v1` for a
   `melodic-software/ci-workflows` workflow, or a full 40-character commit SHA
   listed in that contract's `approvedShas`; any other ref, an unlisted SHA
   included, is refused. The analyzer performs no network access.
5. Each repository-local call is matched to the inputs and secrets that the
   called file declares.
6. Each call of a shared `ci-workflows` action at `@main` is matched to the
   inputs and outputs that `approvedActionContracts` lists. This keeps the list
   that `ci-workflows` compares its changes with complete; it admits no secret
   and no permission.
7. Findings and the process exit status cross back to CI. No repository file,
   GitHub setting, runner, or remote workflow is changed.

## Threats, controls, and evidence

| Threat | Control | Executable evidence |
| --- | --- | --- |
| A caller hands a reusable workflow more than it was reviewed for: another secret, a wider token, or an undeclared input. | The secret map must equal a reviewed map exactly, and each value must be one whole `${{ secrets.NAME }}`. Write permissions must equal the reviewed map, and a contract without one admits no write. Inputs outside `allowedInputs` and `secrets: inherit` fail. | [`runner-policy-caller-contracts.test.mjs`](runner-policy-caller-contracts.test.mjs), [`runner-policy-config-locks-parallel.test.mjs`](runner-policy-config-locks-parallel.test.mjs) (every live contract). |
| A role's secret reaches another role. | A contract with `role` or `roles` accepts only secrets with that role's prefix, and the caller must pass the role as a literal. | Role cases in [`runner-policy-caller-contracts.test.mjs`](runner-policy-caller-contracts.test.mjs) and [`wave-0a-3-contracts.test.mjs`](wave-0a-3-contracts.test.mjs). |
| An impostor commit: anyone can fork the public ci-workflows repository and push a commit, and GitHub serves it as `melodic-software/ci-workflows/...@<sha>`, so a caller pinning that SHA would run unreviewed code with the secrets and permissions its contract admits. | A SHA passes only when its path contract lists it in `approvedShas`; any other 40-hex SHA is refused with a reason naming the path. | [`runner-policy-reusable-pins.test.mjs`](runner-policy-reusable-pins.test.mjs). |
| A moving reference or opaque wrapper changes reviewed execution. | Any tag or branch is refused, except `@main` and `@v1` on `ci-workflows`. Both deliberately move with ci-workflows main, `@v1` after a canary run (see residual risk). Local calls fail on traversal, missing files, cycles, and undeclared inputs or secrets. | [`runner-policy-reusable-pins.test.mjs`](runner-policy-reusable-pins.test.mjs), [`runner-policy-local-reusables.test.mjs`](runner-policy-local-reusables.test.mjs). |
| A pin comment names another commit than the one that runs. | `pin-provenance-drift` compares the two, inside `parallel:` blocks too. | [`runner-policy-pin-provenance.test.mjs`](runner-policy-pin-provenance.test.mjs). |
| YAML ambiguity hides a different workflow graph. | The parser requires unique keys, disables aliases and merge keys, and records parse failures. Only regular top-level workflow files and a regular `.github/workflows/actions.lock` are indexed; symlinks fail closed (`workflow-parse` / `actions-lock-parse`). | Duplicate-key, workflow-symlink and `actions.lock` cases in the same files. |
| Duplicate JSON member names make a policy or schema interpretation-dependent. | The central policy and its schema are preflighted with the pinned parser's strict unique-key mode before `JSON.parse`; diagnostics identify the affected path. This enforces the interoperability guidance in [RFC 8259 section 4](https://www.rfc-editor.org/rfc/rfc8259#section-4). | [`runner-policy.test.mjs`](runner-policy.test.mjs). |
| A temporary second secret or permission map stays forever. | Each needs a date at most 90 days away, and the policy fails the day after. | [`runner-policy-switchovers.test.mjs`](runner-policy-switchovers.test.mjs). |
| A policy or dependency change weakens validation unnoticed. | The schema rejects unknown shapes; component dependencies are exactly locked; CI runs behavioral tests and then audits this repository. | [`policy.schema.json`](policy.schema.json), [`package-lock.json`](package-lock.json), and the `check-policies` CI job. |

The detailed operational contract and current approved references live in the
[component README](README.md) and [`policy.json`](policy.json); this model does
not duplicate those changing inventories.

## Residual and accepted risk

- Standards maintainers review a reusable workflow before its path gets its
  first `approvedReusableWorkflowContracts` entry, and again whenever its
  caller-facing surface changes. Between those reviews a first-party caller at
  `@main` runs whatever ci-workflows main holds, and one at `@v1` the newest
  main commit that passed the canary: a change to a step body, a
  composite action, or a nested workflow inside ci-workflows reaches every such
  caller with no standards review, under the permissions and secrets its
  contract already admits. ci-workflows review and branch protection are the
  control for that content, accepted by the owner's decision to float
  first-party reusable workflows.
- First-party composite actions a caller names directly are written `@main`, but
  the caller's `actions.lock` pins their commit. A ci-workflows action change
  reaches a caller when a standards sync advances that lock, with no standards
  review of the action (owner decision). Until then the caller runs the old
  action, a security fix included. An action contract covers names only, not
  what the action does.
- An approved SHA is judged against its path's current contract, not the one it
  was first reviewed under.
- A caller that drops an input which narrows a reusable workflow gets the
  workflow's default. No rule here reports the missing line; review of the
  caller is the control.
- The analyzer reads only calls to reusable workflows and shared actions. It
  does not judge the permissions, secrets or steps of a job that a repository
  runs itself.
- A pull request can change the analyzer, policy, and tests together. Required
  review, branch governance, pinned CI dependencies, and review of reduced
  negative coverage are repository controls outside the analyzer itself.
- GitHub Actions expression and reusable-workflow semantics can evolve after a
  passing audit. The policy proves only the modeled syntax and reviewed
  platform behavior, not all future control-plane interpretation.

## Review triggers

Re-run this threat model when the analyzer accepts a new secret form,
permission form, local-call shape, contract field, or YAML parser behavior. Also
review it when GitHub changes token, expression, or reusable-workflow
semantics; when the central schema version changes; or after an incident in
which a caller passed something its contract did not intend.

## External authorities

- [OWASP Threat Modeling Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/Threat_Modeling_Cheat_Sheet.html)
- [NIST SP 800-218, Secure Software Development Framework](https://csrc.nist.gov/pubs/sp/800/218/final)
- [GitHub secure use reference](https://docs.github.com/en/actions/reference/security/secure-use)
- [GitHub reusable workflows](https://docs.github.com/en/actions/how-tos/sharing-automations/reuse-workflows)
