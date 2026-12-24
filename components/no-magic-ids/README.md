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

Skips hex SHAs, URLs, compact `YYYYMMDD` dates, round multiples of 1,000,000, exact MiB multiples up to 4 GiB (including powers of two), standard millisecond durations (`3600000`, `86400000`, `604800000`), 32-bit integer bounds (`2147483647`, `4294967295`, `4294967296`), minified/IIFE JS bundles (`*.min.*`, `*.iife.*`), lockfiles, fixtures, `components/trusted-actors/`, and lines justified with `magic-id: allow <reason>` (non-empty reason required), which is only for a number that is not an ID.

A declaration that names the ID passes: a top-level constant (in C#, a `const` member; in Go, also a member of a `const` block) or a YAML key whose name ends in `_ID` or `Id` and whose value is only that number. The IDs in [`trusted-actors.json`](../trusted-actors/trusted-actors.json) stay flagged there, because a constant would copy a value that this file owns. The check does not report one ID that is declared in two files.

## Admission evidence

- **Live consumers:** every repository that runs the `policy-ratchets` check of `melodic-software/ci-workflows`, as a report; `melodic-software/claude-code-plugins`, whose required checks run the command above; and `melodic-software/standards` (tested in `.github/workflows/pr-require-checks.yml` `check-policies` via `npm run test:no-magic-ids` and observed via `npm run lint:no-magic-ids`).
- **Owner and outcome:** Owned by `melodic-software/standards`. Stops hardcoded GitHub numeric IDs and consumer repo names from leaking into reusable modules and callers, with every error pointing to `components/trusted-actors/` or `automation.json`. Rollback removes the directory and the `package.json` / CI entries.
- **Delivery boundary:** Zero-dependency Node ESM policy checker owned in `standards`.
- **Alternatives and overlap:** `biome` and `ruff` generic magic-number rules produce heavy false positives on small arithmetic constants and do not catch quoted GitHub numeric IDs in YAML workflows.
- **Operational fit:** Exercised against `melodic-software/standards` (read-only, zero network calls): 0 false positives.
- **Upstream health & legal/security fit:** First-party Node standard-library script (`node:child_process`, `node:fs/promises`, `node:path`, `node:util`) with zero third-party dependencies.
- **Update path:** Maintained in-repo; no external dependency root.
- **Verification:** `check-no-magic-ids.test.mjs` covers bare 7+ digit IDs, SHA/URL/date/power-of-10 ignores, justified vs blank-reason allow comments, `--forbid-literal`, and fixture/test skipping.

## Enforcement rollout

[`policy-ratchets`](../policy-ratchets/README.md) reports the findings in every repository (`magicIds: "warn"`) and blocks none. The command also runs in `advisory` mode on `melodic-software/standards` (`npm run lint:no-magic-ids`), where a full scan reports 0 findings.
