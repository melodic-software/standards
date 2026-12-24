# Runner roles

Single-source manifest ([`runner-roles.json`](runner-roles.json)), JSON Schema ([`runner-roles.schema.json`](runner-roles.schema.json)), and validator ([`runner-roles.mjs`](runner-roles.mjs)) declaring the canonical GitHub Actions runner role table, default runner labels, and spillover eligibility boundary.

## Role table

| Role | Organization variable | Default runner | Spillover eligible | Trust boundary | Credentials allowed |
| --- | --- | --- | --- | --- | --- |
| `LIGHT` | `RUNNER_ROLE_LIGHT` | `ubuntu-slim` | Yes | `untrusted-spillover` | No |
| `BUILD` | `RUNNER_ROLE_BUILD` | `ubuntu-24.04` | Yes | `untrusted-spillover` | No |
| `AGENT` | `RUNNER_ROLE_AGENT` | `ubuntu-24.04` | Yes | `soc2-ephemeral-vm-spillover` | `modelCredentials` only (no control-plane creds) |
| `HOSTED_LIGHT` | `RUNNER_ROLE_HOSTED_LIGHT` | `ubuntu-slim` | No (immutable) | `immutable-hosted` | Yes |
| `HOSTED_BUILD` | `RUNNER_ROLE_HOSTED_BUILD` | `ubuntu-24.04` | No (immutable) | `immutable-hosted` | Yes |

## Contract invariants

- Every role declares `variable: "RUNNER_ROLE_<ROLE>"` and a non-floating `defaultRunner` label (never `*-latest`).
- `HOSTED_*` roles are GitHub-hosted and may never be mutated by budget failover.

## Validation

```sh
node --test components/runner-roles/runner-roles.test.mjs
node components/runner-roles/runner-roles.mjs --root .
```

## Admission evidence

- **Live consumer:** `melodic-software/standards` (`npm run test:runner-roles`, `npm run lint:runner-roles`) and the `check-runner-roles` action in `melodic-software/ci-workflows`.
- **Owner and outcome:** Owned by `melodic-software/standards`. Gives workflow checks one validated role table and mechanically separates mutable spillover roles from immutable `HOSTED_*` roles. Rollback removes `components/runner-roles/` and reverts the script references.
- **Delivery boundary:** Manifest, JSON Schema, and zero-dependency validator live in `standards`. `check-runner-roles` reads the manifest and keeps built-in defaults for when it is absent. `melodic-software/github-iac` does not read it: `RunnerRoles.cs` there holds its own copy of the role defaults, so change both together.
- **Alternatives and overlap:** [`github-actions-workflows.md`](../../standards/engineering/github-actions-workflows.md) documents workflow authoring guidance; this component provides the machine-validated role table.
- **Operational fit:** Zero-dependency Node ESM script (<20 ms, read-only, offline).
- **Upstream health & legal/security fit:** First-party repository data and Node standard library only.
- **Update path:** Maintained in-repo alongside runner label updates and role lifecycle changes.
- **Verification:** `runner-roles.test.mjs` verifies Ajv Draft 2020-12 schema compliance, role completeness, `RUNNER_ROLE_*` variable derivation, floating-label rejection, and immutable `HOSTED_*` spillover boundaries.
