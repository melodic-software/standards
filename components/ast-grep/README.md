# AST-Grep condition rules

Organization structural lint configuration ([`sgconfig.yaml`](sgconfig.yaml)) and two sets of rules:

- [`no-boolean-literal-equality`](rules/no-boolean-literal-equality.yaml) bans explicit `=== false`, `=== true`, `!== false`, and `!== true` comparisons in TS/JS.
- `positive-condition-first-<language>` bans a negated condition with an else branch in [C#](rules/positive-condition-first-csharp.yaml), [Go](rules/positive-condition-first-go.yaml), [Python](rules/positive-condition-first-python.yaml) and [Shell](rules/positive-condition-first-shell.yaml). In CI and in the [commit hook](../lefthook/README.md#same-verdict-as-ci), a file fails only when it has more of these findings than before, so old ones do not block. ast-grep picks the language by file extension, so neither reads a shell script without one.

## Positive condition first

The rule and the name that each tool gives it are in [`standards/review/code-quality.md`](../../standards/review/code-quality.md#style). The rules only report: a swap can change behavior, for example when a shell branch reads `$?`, so a person or an agent makes it.

**Go, error case first.** `if err != nil { … } else { … }` has a rule of its own, `positive-condition-first-go-error-check`, so that one setting decides it: `severity` in [`rules/positive-condition-first-go.yaml`](rules/positive-condition-first-go.yaml). It is `error`, which reports it; `off` allows it everywhere. One run can allow it with `ast-grep scan --off=positive-condition-first-go-error-check`. An error is a name that is `err` or ends in `Err`.

## Boolean comparisons in other tools

| Ecosystem | Mechanism | Rule / code |
| --- | --- | --- |
| TypeScript / JavaScript | `ast-grep` (enforced via rule) | `no-boolean-literal-equality-{ts,tsx,js}` |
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
- **Owner and outcome:** Owned by `melodic-software/standards`. Enforces idiomatic boolean conditions without redundant `=== true` / `=== false` / `!== true` / `!== false` noise, and puts the positive case of a condition first. Rollback removes `components/ast-grep/`.
- **Delivery boundary:** Config and rules live in `standards`; workflow invocation lives in `ci-workflows`.
- **Alternatives and overlap:** `components/biome/biome.json` enforces `style/noNegationElse` and `suspicious/noDoubleEquals` for JS/TS but has no built-in rule for strict boolean literal equality/inequality. Ruff, golangci-lint, the Roslyn analyzers and ShellCheck have no rule for a negated condition with an else branch. `ast-grep` fills both gaps without custom plugins.
- **Operational fit:** Fast structural YAML rules, read-only, zero network calls.
- **Upstream health & legal/security fit:** Consumes standard upstream `ast-grep` configuration schema (`ruleDirs`, `id`, `language`, `rule`).
- **Update path:** Maintained in-repo alongside linter presets.
- **Verification:** `ast-grep.test.mjs` validates `sgconfig.yaml` and rule YAML structure unconditionally and executes `ast-grep scan` against good and bad fixtures via the pinned `@ast-grep/cli` devDependency.
