# Inline workflow `run:` budget

Deterministic AST scanner enforcing a maximum line count (default `25` lines) on inline `run:` steps across `.github/workflows/*.yml` and `.github/actions/**/action.yml`, including nested `parallel:` step blocks ([code quality review criteria](../../standards/review/code-quality.md#authoring-hygiene)).

## Usage

```sh
node components/inline-run-budget/check-inline-run-budget.mjs --root .
```

Options:

- `--max-lines <n>`: line limit per inline `run:` step (default `25`).
- `--mode enforcing|advisory`: exit `1` on findings (`enforcing`, default) or report without failing (`advisory`).
- `--json`: emit structured JSON output.

To justify a narrow exception on one step, place `# inline-run-budget: allow <reason>` directly above or inside the step's `run:` block with a non-empty reason.

## Admission evidence

- **Live consumer:** `melodic-software/standards` (tested in `.github/workflows/pr-require-checks.yml` `check-policies` via `npm run test:inline-run-budget` and observed via `npm run lint:inline-run-budget`) and `melodic-software/ci-workflows` (`factory-checks.yml` Wave 2.3 gate).
- **Owner and outcome:** Owned by `melodic-software/standards`. Prevents untestable multi-hundred-line inline bash blocks in workflow YAML by naming the co-located script extraction path on every finding. Rollback removes the directory and the `package.json` / CI entries.
- **Delivery boundary:** Executable Node ESM policy checker owned in `standards`; reusable CI execution wraps it from `ci-workflows`.
- **Alternatives and overlap:** `actionlint` lints shell syntax inside `run:` blocks but enforces no line budget; `naming-lint` checks display names only.
- **Operational fit:** Exercised against `melodic-software/standards` (9 workflows, under 100 ms, read-only, zero network calls): 1 baseline finding (`maintenance-audit-action-pins.yml:224`, 30 lines) and 0 false positives. Fails closed on malformed YAML.
- **Upstream health & legal/security fit:** First-party Node ESM using only standard library modules and the repository's pinned `yaml` parser.
- **Update path:** Covered by root `package.json` Dependabot updates.
- **Verification:** `check-inline-run-budget.test.mjs` covers pass/fail boundaries (25 vs 26 lines), recursive `parallel:` blocks, composite actions, justified vs blank-reason allow comments, malformed YAML fail-closed behavior, and directory scanning.

## Enforcement rollout

1. Begins in `advisory` mode on `melodic-software/standards` (`npm run lint:inline-run-budget`) while the single 30-line baseline step in `maintenance-audit-action-pins.yml` is extracted into a co-located script (tracked under `melodic-software/standards#1226`).
2. Promote to `enforcing` on `standards` once that step is extracted and the repo reaches 0 findings; new repositories and `factory-checks.yml` adopters start in `enforcing` mode.
