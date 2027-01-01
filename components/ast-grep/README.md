# AST-Grep rules

Organization structural lint configuration ([`sgconfig.yaml`](sgconfig.yaml)). `ast-grep` picks the language by file extension, so it does not read a shell script without one.

The [staged hook](../lefthook/lib/ast-grep-staged.mjs) and CI `check-static-analysis` use `metadata.gate` from each [rule](rules/). When the count rises in a file, `report` warns and `new-only` blocks regardless of YAML `severity`. Running `ast-grep scan` directly uses `severity`. `severity: off` silences the rule everywhere.
Use `--include-metadata` with JSON output to see the gate.

## Unnamed limits

Run the [usage command](#usage) with `--filter '^unnamed-limit-'` to review timeouts and buffer sizes.
The [good examples](fixtures/good/) show how to name them. [PowerShell](../psscriptanalyzer/README.md#custom-rule) uses its own analyzer.

## Positive condition first

The rule and the name that each tool gives it are in [`standards/review/code-quality.md`](../../standards/review/code-quality.md#style). These are reports because swapping branches can change behavior, for example when a shell branch reads `$?`.

**Go, error case first.** [`positive-condition-first-go-error-check`](rules/positive-condition-first-go.yaml) reports `if err != nil { … } else { … }` for names equal to `err` or ending in `Err`. Silence it once with `ast-grep scan --off=positive-condition-first-go-error-check`.

## Unbounded sleep wait

The rule reports a loop only when all of this holds, and review judges every other loop:

- **Its body only sleeps and prints.** The limit must then be in the condition. A loop that does more can count attempts or leave from its body.
- **It polls:** `until`, `while true`, `while :`, or a `while` whose condition holds a negation, a test, `kill` or `pgrep`. A `while` on any other command can work through a finite input, and `read`, `inotifywait` and `wait` wait for their input or event.
- **Its condition holds no limit.** A limit compares a clock (`SECONDS`, `EPOCHSECONDS`, `date +%s`) or a counter that the condition itself changes, in the direction that ends the loop, with a value on the other side that does not move along: `SECONDS < SECONDS + 5` and `++i < i + 5` never end. The comparison can be in `((…))`, `[[…]]`, `[…]` or `test`. A counter changes by `++`, `--`, or `+=` or `-=` with a written number above zero or a named step: `(i += 0) < 5` never ends. A `shift` in the condition is a limit too, because it fails when too few arguments are left, but `shift 0` never fails. The limit must also be able to end the loop alone: behind `&&` in a `while`, behind `||` in an `until`, and in the last command of the condition, because Bash ignores the result of the commands before it. Other arithmetic, or `SECONDS` in another place, is no limit.

[`workflow-shell-sleep`](../literal-ban-policy/policy.json) also reports `sleep` alone in workflow files.

Other languages have no such rule: a C# `CancellationToken` or a Python method such as `expired()` can hold the limit where the syntax does not show it.

## Hidden listing failure

`hidden-listing-failure-shell` reports `< <(…)` when `git` or `find` runs inside, also in a pipeline or a group. The command that reads a process substitution [does not get its exit status](https://mywiki.wooledge.org/ProcessSubstitution), so a failed listing looks like an empty one, and a script can end with success after it did nothing.

Review these, which the rule does not read: a function, or a launcher such as `command` or `timeout`, that runs `git` or `find` inside; another command in `< <(…)`; and `<(…)` as an argument, as in `diff <(git show a) <(git show b)`.

## Banned commands

`languageInjections` in [`sgconfig.yaml`](sgconfig.yaml) reads the `run` steps of workflows and composite actions as Bash. These rules read them and the shell scripts in `scripts/` and `.github/scripts/`:

- `raw-git-push-force` and `git-push-unpinned-force`: a lease counts only as `<branch>:<sha>` with the 40 characters of a SHA, `$sha`, `${sha}` or `${sha:?}`.
- `git-no-verify-in-automation`: `--no-verify` and `LEFTHOOK=0`.
- `broad-process-kill`: `killall`, and `pkill` without a parent process.
- `adhoc-gh-label-create` and `issue-title-bracket-prefix`.
- `remote-script-pipe-shell`: a download piped into a shell or interpreter that runs its input.
- `rm-unguarded-variable-path`: a recursive delete of a path below a variable that can be empty. [Bash](https://www.gnu.org/software/bash/manual/html_node/Shell-Parameter-Expansion.html) stops on an empty `${work:?}`; ShellCheck [SC2115](https://www.shellcheck.net/wiki/SC2115) covers only `/*` and system folders. `rm-unguarded-variable-path-in-step` is the same rule for `run` steps, where [the runner always sets](https://docs.github.com/en/actions/reference/workflows-and-actions/variables#default-environment-variables) `RUNNER_TEMP` and `GITHUB_WORKSPACE`.

A command behind a [launcher](utils/launcher.yaml) such as `sudo`, `bash -c '…'` or `docker exec` counts too. There the text decides, so `docker exec c echo pkill x` and `curl … | docker exec c echo sh` are false findings.

In a workflow or action file, the [`zero-workflow-comments`](../policy-ratchets/README.md#rules) ratchet blocks an `ast-grep-ignore` comment whatever its reason. An exclusion in `automation.json` counts once it is on the base branch.

Review these, which no rule reads:

- PowerShell, except [`remote-script-pipe-powershell`](../literal-ban-policy/policy.json), which reads one line at a time, and the text of a here-document that a shell runs.
- A shell script without a `.sh` or `.bash` extension.
- A step whose text is one folded command over several lines, and a `run` step that empties `RUNNER_TEMP` first.
- In a quoted program such as `bash -c '…'`: a lease with something other than a SHA after the colon, and in a step a delete below a variable whose name starts with `RU` or `GI`.

## Silent catch

The rule reports a `catch` block in JavaScript and TypeScript that holds no statement and no comment. The [Google TypeScript guide](https://google.github.io/styleguide/tsguide.html#empty-catch-blocks) and [ESLint `no-empty`](https://eslint.org/docs/latest/rules/no-empty) draw the same line. The [comment rule](../../standards/engineering/code-comments.md) decides what a comment there may say, so only one that links an outside source stays. The rule covers tests too, where such a block can hide a failed assertion. Biome's `suspicious/noEmptyBlockStatements` finds the same blocks but also every empty function, which is mostly harmless. Review judges a `catch` block with content and `.catch(() => {})`.

## Browser started outside the launcher

`browser-started-outside-launcher-{javascript,typescript,tsx}` reports code that starts or joins a browser by itself: a Playwright or Puppeteer `launch`, `launchServer` or `connect`, `launchPersistentContext`, `connectOverCDP`, and `spawn` or `exec` and their variants with the name or path of a browser program. The fix is `browserNamed` from [`libraries/browser-launcher`](https://github.com/melodic-software/tools/tree/main/libraries/browser-launcher), which the rule leaves out.

Review these, which the rule does not see:

- An alias, such as `const c = chromium; c.launch()`.
- The path of a browser program in a variable, or a browser behind another program, such as `spawn("cmd", ["/c", "start", "msedge"])`.
- Python, PowerShell and shell.
- Edge through the launcher, as in `browserNamed("windows-edge")`.

The text decides, so a regular expression that reads a browser name, as in `pattern.exec("firefox")`, and a command with a path that ends in one, as in `execSync("git log -- src/chromium ")`, are false findings.

## Anti-tautology and empty tests

These rules block test theater at Layer 2 (`gate: new-only`), enforcing [`standards/engineering/testing-strategy.md`](../../standards/engineering/testing-strategy.md) and [`standards/review/testing.md`](../../standards/review/testing.md#quality-over-volume):

- `tautological-assert-{javascript,typescript,tsx,python,go,csharp}`: reports assertions that compare an expression against itself (`assert.equal(x, x)`, `expect(x).toBe(x)`, `assert x == x`, `assert.Equal(t, x, x)`, `Assert.Equal(x, x)` and their strict/deep equivalents). Expressions containing calls, constructors, `await`, `yield`, channel receives (`<-ch`), assignments (including compound assignments such as `+=`), or increment/decrement operators are allowed so determinism and stateful iterator checks pass; 3-argument C# `Assert.Equal(x, x, comparer)` calls are allowed for custom comparer tests; inequality checks (`x !== x`, `x != x`, `.not.toBe(x)`) are allowed for IEEE 754 `NaN` checks (for not-`NaN` checks, use `Number.isNaN` or `math.isnan`). For equality reflexivity tests, call the equality method directly (`x.__eq__(x) is True`, `Assert.True(x.Equals(x))`) or compare two separately constructed equal instances. Aligns with [ESLint `no-self-compare`](https://eslint.org/docs/latest/rules/no-self-compare) and [Go `staticcheck` SA4000](https://staticcheck.dev/docs/checks/#SA4000).
- `empty-test-{javascript,typescript,tsx}`: reports `test(...)` and `it(...)` calls (and `t.test(...)` subtests) whose callback body contains no executable statement. Intentional deferrals using `test.skip`, `test.todo`, `it.skip`, `it.todo`, or Node `node:test` `{ skip: ... }` / `{ todo: ... }` options are allowed per the [Node.js test runner documentation](https://nodejs.org/api/test.html#skipping-tests).

[`policy-ratchets` `cant-fail-test`](../policy-ratchets/README.md#rules) covers broader test-file heuristics (conditional assertions, early returns, mock-only oracles, runner configs); these `ast-grep` rules provide syntax-aware AST enforcement across every scanned file (measured at 0 findings across 19 scanned repositories).

## Boolean comparisons in other tools

| Ecosystem | Mechanism | Rule / code |
| --- | --- | --- |
| TypeScript / JavaScript | Type-aware review (no syntactic `ast-grep` ban) | idiomatic `=== false` allowed for unions / JSON |
| Python | Ruff (enforced) | `E712` ([`ruff.toml`](../../ruff.toml)) |
| Go | `golangci-lint` (`staticcheck`, enforced) | `S1002` ([`.golangci.yml`](../../.golangci.yml)) |
| .NET / C# | Roslyn (review / optional analyzer) | `IDE0100` remove unnecessary equality operator (distinct from `IDE0075` conditional simplification) |

A syntactic ban on `=== false` or `=== true` would flag idiomatic checks on optional booleans and parsed JSON.

For general guidance on explaining booleans and positive ubiquitous-language antonyms, see [`standards/review/code-quality.md`](../../standards/review/code-quality.md).

## Usage

```sh
ast-grep scan --config components/ast-grep/sgconfig.yaml
```

## Admission evidence

- **Live consumer:** `melodic-software/standards` (`npm run test:ast-grep`) and the `ci-workflows` `check-static-analysis` action that `run-checks.yml` runs.
- **Owner and outcome:** Owned by `melodic-software/standards`. Advises on unnamed limits and negated `if`/`else` conditions across C#, Go, Lua, Python, and Shell without breaking JS/TS union/JSON boolean checks, and blocks shell waits that can last forever, shell listings that hide a failure, banned shell commands, `catch` blocks that drop an error, browsers started outside the launcher, tautological self-comparison assertions, and empty JS/TS test bodies. Rollback removes `components/ast-grep/`.
- **Delivery boundary:** Config and rules live in `standards`; workflow invocation lives in `ci-workflows`.
- **Alternatives and overlap:** `components/biome/biome.json` enforces `style/noNegationElse` and `suspicious/noDoubleEquals` for JS/TS. Ruff, golangci-lint, the Roslyn analyzers and ShellCheck have no rule for a negated condition with an else branch, and ShellCheck has none for a wait without a limit. `ast-grep` fills that gap without custom plugins.
- **Operational fit:** Fast structural YAML rules, read-only, zero network calls.
- **Upstream health & legal/security fit:** Consumes standard upstream `ast-grep` configuration schema (`ruleDirs`, `id`, `language`, `rule`).
- **Update path:** Maintained in-repo alongside linter presets.
- **Verification:** `ast-grep.test.mjs` validates `sgconfig.yaml` and rule YAML structure unconditionally and executes `ast-grep scan` against good and bad fixtures via the pinned `@ast-grep/cli` devDependency.
