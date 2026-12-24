# Context budget

Deterministic policy checker enforcing progressive-disclosure byte and line ceilings on always-loaded instruction files, CI prompts, and workflows ([progressive disclosure](../../standards/engineering/progressive-disclosure.md)).

Canonical default budgets and their formal schema live in [`policy.json`](policy.json) and [`policy.schema.json`](policy.schema.json). This component is the single schema owner for progressive-disclosure byte and line ceilings (`AGENTS.md`, `.github/prompts/*.md`, and `.github/workflows/*.yml`); `components/policy-ratchets` delegates its default `contextBudgetsKb` (`AGENTS.md`, `prompts`), `contextBudgets` (`AGENTS.md` and `prompts` lines) and `maxWorkflowLines` ceilings from `components/context-budget/policy.json` while keeping consumer `automation.json` overrides backward-compatible. This repository runs only the ratchets; the checker here stays because `melodic-software/claude-code-plugins` runs it from `main` in a required check. There, legacy files above the default ceiling record a per-file ratchet in `.github/context-budget.json` (`schemaVersion: 1`, `ratchets.<path>.maxLines` or `maxBytes`, plus a required `reason`).

The 200-line limit on instruction files is Anthropic's target: ["Longer files consume more context and reduce adherence"](https://code.claude.com/docs/en/memory.md#write-effective-instructions). No source gives a number for the `ci-prompts` and `workflows` limits, so they are our own judgment.

## Usage

```sh
node components/context-budget/check-context-budget.mjs --root .
```

## Ownership

- **Owner:** `melodic-software/standards` (the budgets block through `policy-ratchets` in `ci-workflows` `run-checks.yml`).
- **Delivery boundary:** Zero-dependency Node ESM checker and [`policy.json`](policy.json) in `standards`; reusable CI execution in `ci-workflows`.
- **Verification:** `check-context-budget.test.mjs` covers policy validation, byte/line caps, per-file ratchets, and fail-closed rejection of reasonless ratchets.
- **Rollback:** Move the budgets into `components/policy-ratchets/policy.json`, then remove this directory.
