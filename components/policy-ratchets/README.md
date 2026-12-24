# Policy ratchets

Zero-dependency Node ESM CLI enforcing repository `checks.ratchets` rules across workflows, composite actions, source files, test suites, context budgets, and BiDi/UTF-8 safety. Both local pre-PR parity runs and `ci-workflows/.github/actions/check-policy-ratchets` consume this single source of truth.

## Usage

```sh
node components/policy-ratchets/check-policy-ratchets.mjs --root .
node components/policy-ratchets/check-policy-ratchets.mjs --root . --base-ref origin/main --json
node components/policy-ratchets/check-policy-ratchets.mjs --root . --changed
node components/policy-ratchets/check-policy-ratchets.mjs --root . --files .github/workflows/pr-require-checks.yml
```

## CLI options

| Option | Default | Meaning |
| --- | --- | --- |
| `--root <dir>` | current directory | Repository root to scan |
| `--config <path>` | auto-probe `automation.json`, `.github/automation.json` | Repository-relative automation config path; where that file is absent the probe applies, and the shipped defaults are enforced on top of what it finds |
| `--base-ref <ref>` | unset | Base git ref for monotonic diff-ratcheting, trusted `.gitattributes` (`--source=<ref>`), and anti-tampering config merge; a branch name means the fetched `origin` branch before a local branch or tag, and any other revision, such as `HEAD~1`, means what git makes of it |
| `--mode <mode>` | `auto` | `enforcing` or `advisory` replaces the configured mode; `auto` uses the configured mode |
| `--files <path...>` | all tracked files | Explicit repository-relative file list to evaluate |
| `--changed` | `false` | Scan only files changed relative to `HEAD` |
| `--json` | `false` | Emit structured JSON (`{ ok, mode, configSource, configWarning?, filesScanned, blockingFindings, advisoryFindings, mutationReport }`) |

Exit codes: `0` when zero blocking findings occur (or in `advisory` mode), `1` on blocking ratchet violations, `2` on invalid CLI arguments, an invalid `checks.ratchets` setting in the working tree, or a failed git read. With `--base-ref`, files are compared with the merge base. When a shallow checkout holds none, the base ref itself is used, except at the merge commit of a pull request (`GITHUB_REF` is `refs/pull/<n>/merge` and `GITHUB_SHA` is `HEAD`), which is compared with its first parent. Invalid settings at the base ref give a warning, and the shipped defaults plus the working-tree settings apply.

## Rules

- **Workflow & action structure:** `max-inline-run-lines`, `max-inline-script-lines`, `ban-env-scripts`, `max-if-operators`, `ban-if-fromjson`, `ban-if-format-packing`, `max-workflow-inputs` (with per-file overrides), `max-action-inputs`, `zero-workflow-comments`, `max-workflow-lines`, `require-job-timeout`, `require-sha-pins` (optional strict mode), `ban-legacy-github-js`.
- **Code & test hygiene:** `max-params` (JS/TS, Python, Go), `no-deep-parent-traversal`, `cant-fail-test` (JS/TS, Python, C#, Go, Bash, PowerShell, and Playwright/Vitest/Jest/pytest configs — including zero-assertion, inert-assertion, recomputed-expectation, conditional-assertion/early-return, mock-only-oracle, focused-test, and retry-masking checks), `diff-surviving-mutants` (advisory).
- **Suppressions:** `no-suppression-growth` compares the merge base with the working tree and blocks each new suppression that names no category and reason. It is silent without `--base-ref`.
  - It counts inline directives, plus the entries of `zizmor.yaml`, `.gitleaksignore`, and Ruff, Biome and markdownlint config files that switch a rule off or leave a path out. The gitleaks marker counts in every text file and anywhere in a line, as gitleaks reads it.
  - Counts are per tool and rule over all changed files, so a move, a rename or a split adds nothing. A suppression for a whole file, a glob or an excluded path is counted apart, so a wider one is new; dropping it pays for one narrow suppression.
  - A suppression passes with `<category>: <why>` in the comment directly above it, or on its line where the tool still reads the directive then. A config entry and every `owner-keep` also need a link. In a config file, consecutive entries for the same rule can arrive under one reason, but a later entry needs its own. A suppression of every rule (`# noqa`, `disable=all`, a Biome linter that is switched off) never passes.
  - The categories are in [`code-quality.md`](../../standards/review/code-quality.md) under "Lint exclusions instead of fixes".
  - Not seen: other config files (`.shellcheckrc`, `.editorconfig`, project files, golangci-lint), a Ruff rule prefix that covers more than one rule, and the languages that the standard [Biome config](../biome/biome.json) already leaves out.
- **Test wiring:** `unwired-test` reports a test file that nothing runs. It starts at the workflows, the composite actions and `lefthook.yml`, and follows the scripts and package scripts that they call, also in the workspaces.
  - A test counts as run when a runner names it, when a glob or a test command there (`node --test`, `pytest` with its `testpaths`, `unittest discover`, `go test`, `dotnet test`, `Invoke-Pester`, `bats`) covers it, or when a test that runs names it. Names and globs start at the working directory of the step. Values in `env`, `with` and a matrix count as part of a step.
  - Comments, Markdown, path filters and `fixtures/` folders do not count.
  - It reads text and runs nothing, so when in doubt it says nothing: a script that lists every test for another purpose, such as a lint, counts as a runner.
  - `testRunnerFiles` adds runners that the check cannot reach by itself, in any text format, and `testFileGlobs` adds names of test files. Both are lists of globs that add to the built-in ones; a glob must name a folder that starts with a dot. `unwiredTestExceptions` maps a path to the reason why nothing runs it.
  - [`check-repo-contracts.mjs`](../../harness/contracts/check-repo-contracts.mjs) blocks on the same rule in this repository, with the settings in its `automation.json`.
- **Embedded programs:** `max-embedded-program-lines` compares the awk, jq, Python, Node, Perl and PowerShell programs in the changed shell scripts, tests included, with those at the merge base. It is silent without `--base-ref`.
  - A program is all the text that one interpreter call runs as code: its quoted arguments, heredocs, and the variables and arrays used in them. The parts are added up; of the values that a variable can have there, the longest counts. A value that the shell inserts into the program text is part of the program; pass data as an argument or on standard input instead.
  - It blocks a new program of more than `maxEmbeddedProgramLines` non-empty lines, one that grows past that, and any growth of a longer one.
  - Programs are matched by content over all changed files, so a move, a rename, a split of the script or cutting a program into parts adds nothing. A copy is new. A rewrite counts as the old program only in the same file and the same language. Text that several calls share counts once.
  - Not seen: a program that the script writes to a file, passes to its own function without naming the interpreter, or runs through a variable whose name is not that of an interpreter (`$PYTHON_BIN` is seen, `$candidate` is not); a variable set in another file, or made `local` in the function that calls the one with the program; zsh scripts.
- **Security & context budgets:** `bidi-unicode` (reading `.gitattributes` from `--source=<baseRef>` and including `.github/{workflows,actions}/**/fixtures/`), `context-budget` (KB limits via `contextBudgetsKb` plus optional byte-exact `maxBytes` and `maxLines` via `contextBudgets`).
- **Model names:** `model-version` blocks a model name with a version that the change adds, by the rule in [`model-version.json`](../literal-ban-policy/model-version.json). Names that the file already had at the base pass. It has no setting, and it reports nothing without `--base-ref`.

With `--base-ref`, `max-if-operators` and `ban-negated-compound-if` block only what a change adds or grows, also in `enforcing` mode; findings that the base already has at the same path are advisory. A renamed file has no base, so all its findings block. Without `--base-ref`, as in a scheduled run over the whole repository, they block nothing. `ban-negated-compound-if` accepts `!cancelled() && ...`: GitHub [recommends `!cancelled()`](https://docs.github.com/en/actions/reference/workflows-and-actions/expressions#always), and it has no positive form.

No source gives a number for these limits, so their defaults are our own judgment: `maxInlineRunLines`, `maxInlineScriptLines`, `maxEmbeddedProgramLines`, `maxIfOperators`, `maxWorkflowInputs`, `maxActionInputs`, `maxWorkflowLines`, and the `prompts` and `spokes` keys of `contextBudgetsKb`.

Defaults live in [`policy.json`](policy.json) ([`policy.schema.json`](policy.schema.json)). `checks.ratchets` in `automation.json` needs only the values that differ: a scalar or array replaces its default, an object such as `contextBudgetsKb` is merged over it key by key, and `true` or `false` sets an `off`/`warn`/`error` rule to `error` or `off`. The CLI validates `checks.ratchets` against [`ratchet-overrides.schema.json`](ratchet-overrides.schema.json) and names each invalid key. The schema stays in 1:1 key parity with `policy.schema.json` and syncs to `melodic-software/ci-workflows` at `schemas/v1/ratchet-overrides.schema.json` via [`distribution/sync-manifest.yml`](../../distribution/sync-manifest.yml) (`policy-ratchets-schema`). The engine (`check-policy-ratchets.mjs`, `lib/*.mjs`, and `components/bidi-unicode/check-bidi-unicode.mjs`) and `policy.json` are not synced: `ci-workflows` runs the command with `--json` from a `standards` checkout, and [`command-contract.test.mjs`](command-contract.test.mjs) holds the options, exit codes and report fields it uses. Regression suites live in [`check-policy-ratchets.test.mjs`](check-policy-ratchets.test.mjs), [`cant-fail-csharp.test.mjs`](cant-fail-csharp.test.mjs), [`cant-fail-js-flow.test.mjs`](cant-fail-js-flow.test.mjs), [`cant-fail-python.test.mjs`](cant-fail-python.test.mjs), [`code-scanners.test.mjs`](code-scanners.test.mjs), [`workflow-ast-scanner.test.mjs`](workflow-ast-scanner.test.mjs), [`workflow-input-scanner.test.mjs`](workflow-input-scanner.test.mjs), [`linear-scanners.test.mjs`](linear-scanners.test.mjs), [`suppression-scanner.test.mjs`](suppression-scanner.test.mjs), [`suppression-growth.test.mjs`](suppression-growth.test.mjs), [`embedded-programs.test.mjs`](embedded-programs.test.mjs), [`settings-resolution.test.mjs`](settings-resolution.test.mjs), [`configuration.test.mjs`](configuration.test.mjs), [`base-comparison.test.mjs`](base-comparison.test.mjs), [`model-versions.test.mjs`](model-versions.test.mjs), [`unwired-tests.test.mjs`](unwired-tests.test.mjs), [`workflow-yaml-spellings.test.mjs`](workflow-yaml-spellings.test.mjs), and [`remedies.test.mjs`](remedies.test.mjs), which applies each message's stated fix and asserts that the finding clears.
