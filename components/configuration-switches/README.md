# Configuration switches

Single-source manifest ([`switches.json`](switches.json)), JSON Schema ([`switches.schema.json`](switches.schema.json)), and validator ([`switches.mjs`](switches.mjs)) defining all canonical organization and repository automation switches and their fail-closed / opt-out unset defaults.

## Contract invariants

- `_ENABLED` switches are fail-closed (`unsetState: "disabled"`, `failClosed: true`, activated only by `"true"`). Set `AUTOMATION_LANES_REPO_ENABLED` explicitly; see [the naming page](../../standards/engineering/configuration-switch-naming.md).
- `_DISABLED` switches are default-on opt-outs or circuit breakers (`unsetState: "enabled"`, `failClosed: false`, deactivated by `"true"`).
- Every switch declares an explicit GitHub Actions variable scope (`organization` or `repository`) and unset behavior default.

## Validation

```sh
node --test components/configuration-switches/switches.test.mjs components/configuration-switches/switch-docs.test.mjs
node components/configuration-switches/switches.mjs --root .
node components/configuration-switches/switch-docs.mjs check --root .
```

## Admission evidence

- **Live consumer:** `melodic-software/standards` (`npm run test:configuration-switches`, `npm run lint:configuration-switches`) and automation trigger/broker workflows reading canonical switch names, plus the code of each repository that lists the `configuration-switches` component under `managed` in [`sync-manifest.yml`](../../distribution/sync-manifest.yml).
- **Owner and outcome:** Owned by `melodic-software/standards`. Prevents typo drift across workflows, broker services, and documentation while guaranteeing `$0` fail-closed defaults for compute and API key spend. Rollback first removes the component and its target entries from [`sync-manifest.yml`](../../distribution/sync-manifest.yml), then removes `components/configuration-switches/` and reverts the script references.
- **Delivery boundary:** Manifest, schema, and zero-dependency validator live in `standards`. The sync writes `switches.json` to the path that the code of each managed target reads. Workflow callers evaluate switches via `vars.*` in `ci-workflows` and consumer workflows.
- **Alternatives and overlap:** [`configuration-switch-naming.md`](../../standards/engineering/configuration-switch-naming.md) defines naming conventions; this component provides the machine-validated registry of active switches.
- **Operational fit:** Zero-dependency Node ESM script (~20 ms, read-only, offline).
- **Upstream health & legal/security fit:** First-party repository data and Node standard library only.
- **Update path:** Maintained in-repo alongside switch additions and retirements.
- **Verification:** `switches.test.mjs` verifies JSON Schema compliance (Ajv Draft 2020-12 against `schemas/v1/domain-enums.schema.json`), polarity/default consistency, refusal of `overrideScopes` on switches only the organization may define, CLI argument bounds, and malformed manifest rejection.
