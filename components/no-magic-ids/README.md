# No magic IDs

Deterministic scanner flagging bare 7+ digit numeric IDs (GitHub actor, repository, and project field IDs) and optional hardcoded consumer literals (`--forbid-literal`) in code and workflow files ([code quality review criteria](../../standards/review/code-quality.md#local-design), [shareable artifact design](../../standards/engineering/shareable-artifact-design.md)).

## Usage

```sh
node components/no-magic-ids/check-no-magic-ids.mjs --root .
```

Options:

- `--forbid-literal <text>`: repeatable flag to reject hardcoded consumer org or repository strings in reusable workflows and shared libraries.
- `--include-tests`: also scan test and eval files (`*.test.*`, `test_*.py`, `*_test.*`, `tests/`, `test/`, `evals/`; skipped by default).
- `--mode enforcing|advisory`: exit `1` on findings (`enforcing`, default) or report without failing (`advisory`).
- `--json`: emit structured JSON output.

Skips hex SHAs, URLs, compact `YYYYMMDD` dates, round multiples of 1,000,000, exact MiB multiples up to 4 GiB (including powers of two), standard millisecond durations (`3600000`, `86400000`, `604800000`), 32-bit integer bounds (`2147483647`, `4294967295`, `4294967296`), minified/IIFE JS bundles (`*.min.*`, `*.iife.*`), lockfiles, fixtures, `components/trusted-actors/`, and lines justified with `magic-id: allow <reason>` (non-empty reason required).

## Admission evidence

- **Live consumer:** `melodic-software/standards` (tested in `.github/workflows/pr-require-checks.yml` `check-policies` via `npm run test:no-magic-ids` and observed via `npm run lint:no-magic-ids`) and `melodic-software/ci-workflows` (`run-checks.yml` gate).
- **Owner and outcome:** Owned by `melodic-software/standards`. Stops hardcoded GitHub numeric IDs and consumer repo names from leaking into reusable modules and callers, with every error pointing to `components/trusted-actors/` or `automation.json`. Rollback removes the directory and the `package.json` / CI entries.
- **Delivery boundary:** Zero-dependency Node ESM policy checker owned in `standards`; reusable CI execution wraps it from `ci-workflows`.
- **Alternatives and overlap:** `biome` and `ruff` generic magic-number rules produce heavy false positives on small arithmetic constants and do not catch quoted GitHub numeric IDs in YAML workflows.
- **Operational fit:** Exercised against `melodic-software/standards` (under 150 ms, read-only, zero network calls): 0 false positives; surfaced only the 11 literal GitHub actor/bot IDs (`153232337`, `288071998`) in the `claude-lanes` / `pr-review` workflow callers.
- **Upstream health & legal/security fit:** First-party Node standard-library script (`node:child_process`, `node:fs/promises`, `node:path`, `node:util`) with zero third-party dependencies.
- **Update path:** Maintained in-repo; no external dependency root.
- **Verification:** `check-no-magic-ids.test.mjs` covers bare 7+ digit IDs, SHA/URL/date/power-of-10 ignores, justified vs blank-reason allow comments, `--forbid-literal`, and fixture/test skipping.

## Enforcement rollout

1. Begins in `advisory` mode on `melodic-software/standards` (`npm run lint:no-magic-ids`) while the `claude-lanes` caller contract migrates off literal `allowed-author-ids` / `allowed-bot-sender-ids` inputs under Wave 2.2/3.3 (`melodic-software/standards#1226`).
2. Reusable packages (such as `@melodic-software/automation-core` in `ci-workflows`) run in `enforcing` mode with `--forbid-literal melodic-software --forbid-literal claude-code-plugins` from day one.
