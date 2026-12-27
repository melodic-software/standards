# AST-Grep condition rules

Organization structural lint configuration ([`sgconfig.yaml`](sgconfig.yaml)) with advisory condition rules:

- `positive-condition-first-<language>` reports a negated condition with an else branch at `warning` severity (non-blocking) in [C#](rules/positive-condition-first-csharp.yaml), [Go](rules/positive-condition-first-go.yaml), [Python](rules/positive-condition-first-python.yaml) and [Shell](rules/positive-condition-first-shell.yaml). `ast-grep` picks the language by file extension, so it does not read a shell script without one.
- Explicit JS/TS/TSX `=== false` / `=== true` comparisons are intentionally not banned syntactically because `ast-grep` has no type checker and `value === false` is idiomatic for `boolean | undefined` and parsed JSON/YAML values.

## Positive condition first

The rule and the name that each tool gives it are in [`standards/review/code-quality.md`](../../standards/review/code-quality.md#style). The rules report at `warning` severity so natural guard-first or error-first branches do not block commits or CI: a swap can change behavior, for example when a shell branch reads `$?`, so a person or an agent decides whether to rewrite it.

**Go, error case first.** `if err != nil { … } else { … }` has a rule of its own, `positive-condition-first-go-error-check`, so that one setting decides it: `severity` in [`rules/positive-condition-first-go.yaml`](rules/positive-condition-first-go.yaml). It defaults to `warning` (advisory); `off` silences it everywhere. One run can silence it with `ast-grep scan --off=positive-condition-first-go-error-check`. An error is a name that is `err` or ends in `Err`.

## Boolean comparisons in other tools

| Ecosystem | Mechanism | Rule / code |
| --- | --- | --- |
| TypeScript / JavaScript | Type-aware review (no syntactic `ast-grep` ban) | idiomatic `=== false` allowed for unions / JSON |
| Python | Ruff (enforced) | `E712` ([`ruff.toml`](../../ruff.toml)) |
| Go | `golangci-lint` (`staticcheck`, enforced) | `S1002` ([`.golangci.yml`](../../.golangci.yml)) |
| .NET / C# | Roslyn (review / optional analyzer) | `IDE0100` remove unnecessary equality operator (distinct from `IDE0075` conditional simplification) |

For general guidance on explaining booleans and positive ubiquitous-language antonyms, see [`standards/review/code-quality.md`](../../standards/review/code-quality.md).

## Usage

```sh
ast-grep scan --config components/ast-grep/sgconfig.yaml
```

## Admission evidence

- **Live consumer:** `melodic-software/standards` (`npm run test:ast-grep`) and the `ci-workflows` `check-static-analysis` action that `run-checks.yml` runs.
- **Owner and outcome:** Owned by `melodic-software/standards`. Advises on negated `if`/`else` conditions across C#, Go, Python, and Shell without breaking JS/TS union/JSON boolean checks. Rollback removes `components/ast-grep/`.
- **Delivery boundary:** Config and rules live in `standards`; workflow invocation lives in `ci-workflows`.
- **Alternatives and overlap:** `components/biome/biome.json` enforces `style/noNegationElse` and `suspicious/noDoubleEquals` for JS/TS. Ruff, golangci-lint, the Roslyn analyzers and ShellCheck have no rule for a negated condition with an else branch. `ast-grep` fills that gap without custom plugins.
- **Operational fit:** Fast structural YAML rules, read-only, zero network calls.
- **Upstream health & legal/security fit:** Consumes standard upstream `ast-grep` configuration schema (`ruleDirs`, `id`, `language`, `rule`).
- **Update path:** Maintained in-repo alongside linter presets.
- **Verification:** `ast-grep.test.mjs` validates `sgconfig.yaml` and rule YAML structure unconditionally and executes `ast-grep scan` against good and bad fixtures via the pinned `@ast-grep/cli` devDependency.
