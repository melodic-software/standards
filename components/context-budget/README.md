# Context budget

Deterministic policy checker enforcing progressive-disclosure byte and line ceilings on always-loaded instruction files (`AGENTS.md`, `CLAUDE.md`), CI prompt entrypoints (`.github/prompts/*.md`), and workflow files (`.github/workflows/*.yml`) ([progressive disclosure](../../standards/engineering/progressive-disclosure.md)).

## Default budgets (`policy.json`)

| Budget ID | Globs | Max bytes | Max lines |
| --- | --- | ---: | ---: |
| `always-loaded-instructions` | `AGENTS.md`, `CLAUDE.md` | `8192` | `200` |
| `ci-prompts` | `.github/prompts/*.md` | `3072` | `100` |
| `workflows` | `.github/workflows/*.yml`, `.github/workflows/*.yaml` | — | `500` |

A repository with a legacy file above the default ceiling records a per-file ratchet in `.github/context-budget.json` (`schemaVersion: 1`, `ratchets.<path>.maxLines` or `maxBytes`, plus a required `reason`) so the file cannot grow further while every other file enforces the default ceiling.

## Usage

```sh
node components/context-budget/check-context-budget.mjs --root .
```

## Admission evidence

- **Live consumer:** `melodic-software/standards` (enforced blocking in `.github/workflows/pr-require-checks.yml` `check-policies` via `npm run test:context-budget` and `npm run lint:context-budget`) and `melodic-software/ci-workflows` (`factory-checks.yml` Wave 2.3 gate).
- **Owner and outcome:** Owned by `melodic-software/standards`. Prevents always-loaded instruction files, CI prompts, and workflows from silently growing into context-draining monoliths. Rollback removes the directory, `.github/context-budget.json`, and the `package.json` / CI entries.
- **Delivery boundary:** Zero-dependency Node ESM policy checker and `policy.json` owned in `standards`; reusable CI execution wraps it from `ci-workflows`.
- **Alternatives and overlap:** `markdownlint` checks syntax and formatting, not byte/line context budgets; `naming-lint` checks workflow names only.
- **Operational fit:** Exercised against `melodic-software/standards` (10 budgeted files, under 50 ms, read-only, zero network calls): `AGENTS.md` (22 lines, 1,073 bytes) and 8 of 9 workflows pass under defaults; `.github/workflows/pr-require-checks.yml` is ratcheted in `.github/context-budget.json` pending `factory-checks.yml` migration.
- **Upstream health & legal/security fit:** First-party Node standard-library script with zero third-party dependencies.
- **Update path:** Maintained in-repo; no external dependency root.
- **Verification:** `check-context-budget.test.mjs` covers policy validation, pass/fail byte and line caps, per-file ratchets, and fail-closed rejection of reasonless ratchets.

## Enforcement rollout

Begins **blocking** on `melodic-software/standards` immediately because live observation proved 0 false positives across all 10 budgeted files with one explicit ratchet recorded in `.github/context-budget.json` for `pr-require-checks.yml`.
