# AST-Grep boolean comparison rule

Organization structural lint configuration ([`sgconfig.yaml`](sgconfig.yaml)) and TS/JS AST rule ([`rules/no-boolean-literal-equality.yaml`](rules/no-boolean-literal-equality.yaml)) banning explicit `=== false`, `=== true`, `!== false`, and `!== true` comparisons.

## Cross-ecosystem pairing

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
- **Owner and outcome:** Owned by `melodic-software/standards`. Enforces idiomatic boolean conditions without redundant `=== true` / `=== false` / `!== true` / `!== false` noise alongside existing Biome `style/noNegationElse`. Rollback removes `components/ast-grep/`.
- **Delivery boundary:** Config and rules live in `standards`; workflow invocation lives in `ci-workflows`.
- **Alternatives and overlap:** `components/biome/biome.json` enforces `style/noNegationElse`, `suspicious/noDoubleEquals`, and `suspicious/noUnnecessaryConditions` but has no built-in rule for strict boolean literal equality/inequality; `ast-grep` fills that narrow AST gap without custom JS plugins.
- **Operational fit:** Fast structural YAML rules, read-only, zero network calls.
- **Upstream health & legal/security fit:** Consumes standard upstream `ast-grep` configuration schema (`ruleDirs`, `id`, `language`, `rule`).
- **Update path:** Maintained in-repo alongside linter presets.
- **Verification:** `ast-grep.test.mjs` validates `sgconfig.yaml` and rule YAML structure unconditionally and executes `ast-grep scan` against good and bad fixtures via the pinned `@ast-grep/cli` devDependency.
