# AST-Grep rules

Organization structural lint configuration ([`sgconfig.yaml`](sgconfig.yaml)). `ast-grep` picks the language by file extension, so it does not read a shell script without one.

- `positive-condition-first-<language>` reports a negated condition with an else branch at `warning` severity (non-blocking) in [C#](rules/positive-condition-first-csharp.yaml), [Go](rules/positive-condition-first-go.yaml), [Python](rules/positive-condition-first-python.yaml) and [Shell](rules/positive-condition-first-shell.yaml).
- [`unbounded-sleep-wait-shell`](rules/unbounded-sleep-wait-shell.yaml) reports a shell polling loop that only sleeps and has no limit, at `error` severity (blocking).
- Explicit JS/TS/TSX `=== false` / `=== true` comparisons are intentionally not banned syntactically because `ast-grep` has no type checker and `value === false` is idiomatic for `boolean | undefined` and parsed JSON/YAML values.

## Positive condition first

The rule and the name that each tool gives it are in [`standards/review/code-quality.md`](../../standards/review/code-quality.md#style). The rules report at `warning` severity so natural guard-first or error-first branches do not block commits or CI: a swap can change behavior, for example when a shell branch reads `$?`, so a person or an agent decides whether to rewrite it.

**Go, error case first.** `if err != nil { … } else { … }` has a rule of its own, `positive-condition-first-go-error-check`, so that one setting decides it: `severity` in [`rules/positive-condition-first-go.yaml`](rules/positive-condition-first-go.yaml). It defaults to `warning` (advisory); `off` silences it everywhere. One run can silence it with `ast-grep scan --off=positive-condition-first-go-error-check`. An error is a name that is `err` or ends in `Err`.

## Unbounded sleep wait

The rule reports a loop only when all of this holds, and review judges every other loop:

- **Its body only sleeps and prints.** The limit must then be in the condition. A loop that does more can count attempts or leave from its body.
- **It polls:** `until`, `while true`, `while :`, or a `while` whose condition holds a negation, a test, `kill` or `pgrep`. A `while` on any other command can work through a finite input, and `read`, `inotifywait` and `wait` wait for their input or event.
- **Its condition holds no limit.** A limit compares a clock (`SECONDS`, `EPOCHSECONDS`, `date +%s`) or a counter that the condition itself changes, in the direction that ends the loop, with a value on the other side that does not move along: `SECONDS < SECONDS + 5` and `++i < i + 5` never end. The comparison can be in `((…))`, `[[…]]`, `[…]` or `test`. A counter changes by `++`, `--`, or `+=` or `-=` with a written number above zero or a named step: `(i += 0) < 5` never ends. A `shift` in the condition is a limit too, because it fails when too few arguments are left, but `shift 0` never fails. The limit must also be able to end the loop alone: behind `&&` in a `while`, behind `||` in an `until`, and in the last command of the condition, because Bash ignores the result of the commands before it. Other arithmetic, or `SECONDS` in another place, is no limit.

[`workflow-shell-sleep`](../literal-ban-policy/policy.json) covers workflow files.

Other languages have no such rule: a C# `CancellationToken` or a Python method such as `expired()` can hold the limit where the syntax does not show it.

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
- **Owner and outcome:** Owned by `melodic-software/standards`. Advises on negated `if`/`else` conditions across C#, Go, Python, and Shell without breaking JS/TS union/JSON boolean checks, and blocks shell waits that can last forever. Rollback removes `components/ast-grep/`.
- **Delivery boundary:** Config and rules live in `standards`; workflow invocation lives in `ci-workflows`.
- **Alternatives and overlap:** `components/biome/biome.json` enforces `style/noNegationElse` and `suspicious/noDoubleEquals` for JS/TS. Ruff, golangci-lint, the Roslyn analyzers and ShellCheck have no rule for a negated condition with an else branch, and ShellCheck has none for a wait without a limit. `ast-grep` fills that gap without custom plugins.
- **Operational fit:** Fast structural YAML rules, read-only, zero network calls.
- **Upstream health & legal/security fit:** Consumes standard upstream `ast-grep` configuration schema (`ruleDirs`, `id`, `language`, `rule`).
- **Update path:** Maintained in-repo alongside linter presets.
- **Verification:** `ast-grep.test.mjs` validates `sgconfig.yaml` and rule YAML structure unconditionally and executes `ast-grep scan` against good and bad fixtures via the pinned `@ast-grep/cli` devDependency.
