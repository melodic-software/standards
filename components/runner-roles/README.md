# Runner roles

Single-source manifest ([`runner-roles.json`](runner-roles.json)), JSON Schema ([`runner-roles.schema.json`](runner-roles.schema.json)), and validator ([`runner-roles.mjs`](runner-roles.mjs)) declaring the canonical GitHub Actions runner role table, default runner labels, and spillover eligibility boundary.

## Role table

| Role | Organization variable | Workflow fallback (`defaultRunner`) | Private-org primary (`github-iac`) | Spillover eligible | Trust boundary | Credentials allowed |
| --- | --- | --- | --- | --- | --- | --- |
| `LIGHT` | `RUNNER_ROLE_LIGHT` | `ubuntu-slim` | `ubuntu-slim` (`tier-0-ghec`) | Yes | `untrusted-spillover` | No |
| `BUILD` | `RUNNER_ROLE_BUILD` | `ubuntu-24.04` | `ubuntu-24.04-arm` (`tier-0-ghec`) | Yes | `untrusted-spillover` | No |
| `AGENT` | `RUNNER_ROLE_AGENT` | `ubuntu-24.04` | `ubuntu-24.04-arm` (`tier-0-ghec`) | Yes | `soc2-ephemeral-vm-spillover` | `modelCredentials` only (no control-plane creds) |
| `SELF_HOSTED_AGENT` | `RUNNER_ROLE_SELF_HOSTED_AGENT` | `self-hosted-agent` | `self-hosted-agent` (immutable) | No (immutable) | `dedicated-self-hosted` | `modelCredentials` only (ambient `local-session`; no control-plane creds) |
| `HOSTED_LIGHT` | `RUNNER_ROLE_HOSTED_LIGHT` | `ubuntu-slim` | `ubuntu-slim` (immutable) | No (immutable) | `immutable-hosted` | Yes |
| `HOSTED_BUILD` | `RUNNER_ROLE_HOSTED_BUILD` | `ubuntu-24.04` | `ubuntu-24.04` (immutable) | No (immutable) | `immutable-hosted` | Yes |

## Contract invariants

- Every role declares `variable: "RUNNER_ROLE_<ROLE>"` and a non-floating `defaultRunner` label (never `*-latest`).
- `defaultRunner` is the workflow fallback literal enforced by `check-runner-roles`. For the five GitHub-hosted roles (`LIGHT`, `BUILD`, `AGENT`, `HOSTED_LIGHT`, `HOSTED_BUILD`), it serves public repositories, fork pull requests, and unset org variables while preserving x64 compatibility; private repositories resolve `RUNNER_ROLE_*` variables provisioned by `melodic-software/github-iac` from `config/ci-budget/runner-tiers.json` (`tier-0-ghec.roleTargets`), which targets `ubuntu-24.04-arm` for `BUILD` and `AGENT` while keeping `HOSTED_BUILD` on `ubuntu-24.04`.
- `SELF_HOSTED_AGENT` routes agent stages to a dedicated owner-managed self-hosted runner pool (`dedicated-self-hosted` trust boundary, `defaultRunner: "self-hosted-agent"`) for `local-session` authentication; it is never mutated by budget spillover (`check-runner-roles` flags any `RUNNER_ROLE_SELF_HOSTED_AGENT` drift from `self-hosted-agent`) and never permitted `controlPlaneCredentials`. Public repositories may use `SELF_HOSTED_AGENT` only on allowlisted trusted triggers (`merge_group`, `push`, `schedule`, `workflow_call`, `workflow_dispatch`) or behind `melodic-software/ci-workflows/.github/workflows/verify-trigger.yml@v1` with a closed `&&`-only `needs.<id>.outputs.proceed == 'true'` guard; `check-runner-roles` follows same-repository (`./` and `$/`) workflow calls and rejects untrusted public triggers. Remote reusable workflow callees are not statically traversed across repositories, so each reusable workflow's own `verify-trigger` enforcement and the `self-hosted-agent` runner group's repository access controls in `github-iac` enforce the cross-repository boundary. Reusable agent helpers declaring `inputs.runner-role` may select strictly between `AGENT` and `SELF_HOSTED_AGENT` via `AGENT_ROLE_EXPRESSION` (never a free-form machine label).
- `HOSTED_*` roles are GitHub-hosted and may never be mutated by budget failover.

## Admission evidence

- **Live consumer:** `melodic-software/standards` (`npm run test:runner-roles`, `npm run lint:runner-roles`) and the `check-runner-roles` action in `melodic-software/ci-workflows`, which runs the check from a checkout of this repository.
- **Owner and outcome:** Owned by `melodic-software/standards`. Gives workflow checks one validated role table and mechanically separates mutable spillover roles from immutable `HOSTED_*` roles. Rollback removes `components/runner-roles/` and reverts the script references.
- **Delivery boundary:** Manifest, JSON Schema, and zero-dependency validator live in `standards`. `check-runner-roles` reads `defaultRunner` as the workflow fallback, and fails when the manifest cannot be read. `melodic-software/github-iac` does not read this manifest directly: `RunnerRoles.cs` loads private-org spillover primary targets (`RUNNER_ROLE_LIGHT`, `RUNNER_ROLE_BUILD`, `RUNNER_ROLE_AGENT`) from `config/ci-budget/runner-tiers.json` (`tier-0-ghec.roleTargets`) and keeps `SELF_HOSTED_AGENT` (`self-hosted-agent`), `HOSTED_LIGHT` (`ubuntu-slim`), and `HOSTED_BUILD` (`ubuntu-24.04`) immutable, so reconcile role additions or fallback changes across both repos.
- **Alternatives and overlap:** [`github-actions-workflows.md`](../../standards/engineering/github-actions-workflows.md) documents workflow authoring guidance; this component provides the machine-validated role table.
- **Operational fit:** Zero-dependency Node ESM script (<20 ms, read-only, offline).
- **Upstream health & legal/security fit:** First-party repository data and Node standard library only.
- **Update path:** Maintained in-repo alongside runner label updates and role lifecycle changes.
- **Verification:** `runner-roles.test.mjs` verifies Ajv Draft 2020-12 schema compliance, role completeness, `RUNNER_ROLE_*` variable derivation, floating-label rejection, `SELF_HOSTED_AGENT` `dedicated-self-hosted` invariants, and immutable `HOSTED_*` spillover boundaries.
