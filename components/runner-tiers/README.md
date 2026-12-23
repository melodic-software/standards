# Runner tiers

Single-source manifest ([`runner-tiers.json`](runner-tiers.json)), JSON Schema ([`runner-tiers.schema.json`](runner-tiers.schema.json)), and validator ([`runner-tiers.mjs`](runner-tiers.mjs)) declaring the deterministic multi-tier CI runner budget failover ladder aligned with `melodic-software/ci-workflows` (`reconcile-ci-budget-failover`).

## Failover ladder

| Order | Tier ID | Kind | Thresholds / caps |
| --- | --- | --- | --- |
| 0 | `tier-0-ghec` | `primary-budget` | `$300` monthly budget, `85%` trip (`15%` protected deploy reserve), `92%` lag-aware hard alert |
| 1 | `tier-1-blacksmith` | `free-minutes` | `3,000m` free cap, `2,700m` trip |
| 2 | `tier-2-aca-jobs` | `free-minutes` | `1,500m` free non-Docker `LIGHT` cap, `1,350m` trip |
| 3 | `tier-3-ubicloud` | `paid-metered` | `$0.00125/m`, `$25` soft alert, `$45` hard stop |
| 4 | `pause` | `pause` | Routes non-secret spillover roles to `ci-budget-paused` |

## Contract invariants

- `protectedRoles` (`RUNNER_ROLE_HOSTED_LIGHT`, `RUNNER_ROLE_HOSTED_BUILD`) are strictly isolated from `spilloverRoles` (`RUNNER_ROLE_LIGHT`, `RUNNER_ROLE_BUILD`, `RUNNER_ROLE_AGENT`) and may never appear in any tier's `roleTargets`.
- `tier-0-ghec.roleTargets` matches the spillover defaults in [`components/runner-roles/runner-roles.json`](../runner-roles/runner-roles.json).
- `tripPercent + protectedReservePercent <= 100`, `tripPercent < hardAlertPercent <= 100`, `tripMinutes <= freeMinutesCap`, and `softAlertUsd < hardStopUsd`.

## Validation

```sh
node --test components/runner-tiers/runner-tiers.test.mjs
node components/runner-tiers/runner-tiers.mjs --root .
```

## Admission evidence

- **Live consumer:** `melodic-software/standards` (`npm run test:runner-tiers`, `npm run lint:runner-tiers`) and `melodic-software/ci-workflows` `.github/actions/reconcile-ci-budget-failover/`.
- **Owner and outcome:** Owned by `melodic-software/standards`. Establishes a single declarative spillover ladder so budget thresholds, reserve margins, and protected-role invariants cannot drift across repos. Rollback removes `components/runner-tiers/` and reverts the script references.
- **Delivery boundary:** Manifest, JSON Schema, and zero-dependency validator live in `standards`; `ci-workflows` executes the deterministic failover state machine against this contract.
- **Alternatives and overlap:** [`components/runner-roles/README.md`](../runner-roles/README.md) defines canonical role defaults and spillover eligibility; this component defines the ordered failover tiers that govern spillover role targets.
- **Operational fit:** Zero-dependency Node ESM script (<20 ms, read-only, offline).
- **Upstream health & legal/security fit:** First-party repository data and Node standard library only.
- **Update path:** Maintained in-repo alongside budget cap and runner provider changes.
- **Verification:** `runner-tiers.test.mjs` verifies Ajv Draft 2020-12 schema compliance, threshold bounds, protected-role isolation, cross-manifest alignment with `components/runner-roles/runner-roles.json`, and CLI argument validation.
