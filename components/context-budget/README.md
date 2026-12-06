# Context budget

Deterministic policy checker enforcing progressive-disclosure byte and line ceilings on always-loaded instruction files, CI prompts, and workflows ([progressive disclosure](../../standards/engineering/progressive-disclosure.md)).

Canonical default budgets live in [`policy.json`](policy.json). Legacy files above the default ceiling record a per-file ratchet in `.github/context-budget.json` (`schemaVersion: 1`, `ratchets.<path>.maxLines` or `maxBytes`, plus a required `reason`).

## Usage

```sh
node components/context-budget/check-context-budget.mjs --root .
```

## Ownership

- **Owner:** `melodic-software/standards` (blocking in `pr-require-checks.yml` `check-policies` and `ci-workflows` `factory-checks.yml`).
- **Delivery boundary:** Zero-dependency Node ESM checker and [`policy.json`](policy.json) in `standards`; reusable CI execution in `ci-workflows`.
- **Verification:** `check-context-budget.test.mjs` covers policy validation, byte/line caps, per-file ratchets, and fail-closed rejection of reasonless ratchets.
- **Rollback:** Remove this directory, `.github/context-budget.json`, and the `package.json` / CI entries.
