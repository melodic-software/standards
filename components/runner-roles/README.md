# Runner roles

Single-source manifest ([`runner-roles.json`](runner-roles.json)), JSON Schema ([`runner-roles.schema.json`](runner-roles.schema.json)), and validator ([`runner-roles.mjs`](runner-roles.mjs)) declaring the canonical GitHub Actions runner role table, default runner labels, and spillover eligibility boundary.

## Role table

| Role | Organization variable | Default runner | Spillover eligible | Credentials allowed |
| --- | --- | --- | --- | --- |
| `LIGHT` | `RUNNER_ROLE_LIGHT` | `ubuntu-slim` | Yes | No |
| `BUILD` | `RUNNER_ROLE_BUILD` | `ubuntu-24.04` | Yes | No |
| `AGENT` | `RUNNER_ROLE_AGENT` | `ubuntu-24.04` | Yes | No |
| `HOSTED_LIGHT` | `RUNNER_ROLE_HOSTED_LIGHT` | `ubuntu-slim` | No (immutable) | Yes |
| `HOSTED_BUILD` | `RUNNER_ROLE_HOSTED_BUILD` | `ubuntu-24.04` | No (immutable) | Yes |

## Contract invariants

- Every role declares `variable: "RUNNER_ROLE_<ROLE>"` and a non-floating `defaultRunner` label (never `*-latest`).
- `LIGHT`, `BUILD`, and `AGENT` are non-secret spillover roles (`spilloverEligible: true`, `credentialsAllowed: false`).
- `HOSTED_LIGHT` and `HOSTED_BUILD` are immutable GitHub-hosted roles (`spilloverEligible: false`, `credentialsAllowed: true`) and may never be mutated by budget failover.

## Validation

```sh
node --test components/runner-roles/runner-roles.test.mjs
node components/runner-roles/runner-roles.mjs --root .
```

## Admission evidence

- **Live consumer:** `melodic-software/standards` (`npm run test:runner-roles`, `npm run lint:runner-roles`), `melodic-software/github-iac` (`RunnerRoles`), and `melodic-software/ci-workflows` runner-role checks and budget failover.
- **Owner and outcome:** Owned by `melodic-software/standards`. Eliminates hardcoded role-to-runner drift across IaC, workflows, and failover policy while mechanically separating mutable spillover roles from immutable `HOSTED_*` roles. Rollback removes `components/runner-roles/` and reverts the script references.
- **Delivery boundary:** Manifest, JSON Schema, and zero-dependency validator live in `standards`; IaC and workflow tooling read the canonical table without redefining role defaults.
- **Alternatives and overlap:** [`github-actions-workflows.md`](../../standards/engineering/github-actions-workflows.md) documents workflow authoring guidance; this component provides the machine-validated role table.
- **Operational fit:** Zero-dependency Node ESM script (<20 ms, read-only, offline).
- **Upstream health & legal/security fit:** First-party repository data and Node standard library only.
- **Update path:** Maintained in-repo alongside runner label updates and role lifecycle changes.
- **Verification:** `runner-roles.test.mjs` verifies Ajv Draft 2020-12 schema compliance, role completeness, `RUNNER_ROLE_*` variable derivation, floating-label rejection, and immutable `HOSTED_*` spillover boundaries.
