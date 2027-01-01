# Enforceability tiers

Some conventions a tool can decide alone; some need a tool to flag candidates and a human to judge; some are pure judgment no tool can make. Classifying a convention by which tier it belongs to is what keeps this catalog honest: a rule a tool *can* own should move into a component config and stop reaching reviewers, while a rule that is irreducibly judgment should stay in prose and not pretend to be automatable. Tool-enforceable rules belong to `components/` (or their root-canonical payload); reasoning-only rules live here in `standards/`.

## The three tiers

| Tier | Who decides | When it applies |
|---|---|---|
| **Deterministic** | a linter, analyzer, or hook alone: pass/fail, no judgment | existence, format, syntax, exact match, count, path shape |
| **Detect-then-judge** | a tool flags candidates (advisory); a human or agent rules on each | a mechanical signal narrows the set, but the verdict needs meaning or context |
| **Reasoning-only** | a human or agent against written criteria: no tool can decide | meaning, intent, fit, abstraction quality, semantic equivalence |

Deterministic examples are the kind of thing executable components own: a banned symbol, a code-style rule at error severity, a secret pattern, a malformed file. Detect-then-judge covers things like a near-duplicate flagged for a human to decide whether to extract, or an unrecognized CLI flag flagged for the author to confirm against the tool's help. Reasoning-only covers "is this the right abstraction", "does this name track its responsibility", "does this comment carry something the code cannot".

## Rule of thumb

Existence, format, and syntax are **deterministic**. Meaning, intent, and fit are **reasoning-only**. **Detect-then-judge** is the middle: a cheap mechanical pass narrows the candidate set, then a human or agent rules on each survivor, never an auto-fix, because the deciding step is judgment and a confident false-positive fix is worse than a flag.

A finding can only climb to a tier its *nature* allows. No amount of cleverness makes "is this the right abstraction" deterministic; no review discipline is needed for "does this file parse" once a tool owns it.

## Routing a recurring finding

When review keeps catching the same issue, classify its tier and move it as far up the enforcement hierarchy as the tier permits:

- **Deterministic** → a linter, analyzer, or commit hook. The issue stops reaching review entirely.
- **Detect-then-judge** → a tool that flags (advisory) plus a human verdict. Keep it advisory.
- **Reasoning-only** → it stays in convention prose and review criteria. Not scriptable; do not pretend otherwise.

Tier classification answers *can* this be mechanized. Whether a candidate is *worth* mechanizing, given the false-positive rate, the maintenance cost, and how often it actually fires, is a separate decision, and the default answer is "not yet". Classify the tier first; justify the automation second.

## Where each recurring rule is enforced

The rules that the [agent operating rules](https://github.com/melodic-software/agent-prompts/blob/main/prompts/ROOT.md), the [organization overrides](https://github.com/melodic-software/standards/blob/main/standards/process/agent-prompt-overrides.md), [agent safety](https://github.com/melodic-software/standards/blob/main/standards/process/agent-safety.md) and retired decision records state again and again, from the audit in [#1861](https://github.com/melodic-software/standards/issues/1861). A check reads committed files; what an agent types in a session stays with the prose.

### Partly enforced

No check below covers its whole rule, so the prose stays, and the last column stays with the author and the reviewer.

**Literal bans.** Rule ids without a link belong to the [literal bans](https://github.com/melodic-software/standards/blob/main/components/literal-ban-policy/policy.json). Two scanners apply them, and they block different things:

- **[`policy-ratchets`](https://github.com/melodic-software/standards/blob/main/components/policy-ratchets/README.md)**, in CI and with `--staged` in the commit hook of each repository that has an `automation.json`, unless that sets `checks.runChecks.policyRatchets: false`. In its default `enforcing` mode it blocks every violation in the files that it reads, so in the hook also an old one in a staged file. With `mode: "auto"` it blocks only what a change adds, and nothing in a run without a base. With `mode: "advisory"` or `bannedLiterals: "warn"` it reports them and blocks none, and with `bannedLiterals: "off"` it does not look for them. An exception takes one file out of one rule.
- **The standalone scanner** with `--base`, `check-literal-bans.mjs --base HEAD`, in the commit hook of a repository that has no `automation.json` or switches the ratchets off, and for the vendored folders that they skip. It blocks only what a change adds.

Where a row names no other files, they read workflows, composite actions, `scripts/` and `.github/scripts/`, and most leave out tests, fixtures and evals. The rules that link to [banned commands](https://github.com/melodic-software/standards/blob/main/components/ast-grep/README.md#banned-commands) are ast-grep rules, which block what a change adds. That section also lists the forms that no rule reads.

Review other commands in PowerShell, and those in Markdown, JavaScript or Python, in a here-document that a shell runs, and those passed to a program that is not in the [list of launchers](https://github.com/melodic-software/standards/blob/main/components/ast-grep/utils/launcher.yaml), such as `cmd /c`, `taskset`, `parallel` and `retry`. The checks cover the `xargs` command line. Review arguments built from standard input, as in `curl … | xargs bash`.

| Rule | What a check matches, and where | Mode | Left to review |
|---|---|---|---|
| A wait uses an event or has a limit (retired `game-studio` ADR 0012) | `workflow-shell-sleep`: in a workflow, the word `sleep` after a space, `;`, `&`, `\|` or the start of the line and before a digit, `$`, a backtick or `infinity`. `playwright-wait-for-timeout`: `waitForTimeout` in Playwright tests. [`unbounded-sleep-wait-shell`](https://github.com/melodic-software/standards/blob/main/components/ast-grep/README.md#unbounded-sleep-wait): in `.sh` and `.bash` files and `run` steps, a polling loop that only sleeps or prints and whose condition holds no fixed deadline, counter or `shift` of at least one argument | Blocks; the loop rule blocks only added findings in the commit hook | `/bin/sleep 10`, `sleep .5` and a quoted `run: "sleep 5"` in a workflow; a loop that does more than sleep; a plain `sleep` in a composite action, scripts without an extension and other languages; the ADR's limit of four minutes for one command, and sleeping only for an outside system that sends no event |
| A force push pins the SHA it replaces | [`raw-git-push-force`](https://github.com/melodic-software/standards/blob/main/components/ast-grep/README.md#banned-commands): `--force` and `-f`. [`git-push-unpinned-force`](https://github.com/melodic-software/standards/blob/main/components/ast-grep/README.md#banned-commands): a lease other than `<branch>:` with a SHA of 40 characters, `$sha`, `${sha}` or `${sha:?}`, and a `+` refspec | Blocks | Whether a variable holds the SHA from the start of the rewrite; a push built from an argument list, or from a refspec in the git config; `--mirror` |
| A recursive delete guards its variable | [`rm-unguarded-variable-path`](https://github.com/melodic-software/standards/blob/main/components/ast-grep/README.md#banned-commands): `rm -r` on a path that becomes `/…` or a bare glob when a variable or a command substitution is empty, in `.sh`, `.bash`, workflows and actions; `RUNNER_TEMP` and `GITHUB_WORKSPACE` are exempt in a `run` step. `rm-command-substitution`: `rm -r` or `rm -f` on `$(…)`. ShellCheck [SC2115](https://www.shellcheck.net/wiki/SC2115): `/*` and system folders below a variable | Blocks | Scripts without an extension or in other folders; a variable after a folder name, as in `~/$name`; a `${{ … }}` expression that can be empty; `cd` before a delete; `find -delete`, paths passed to `xargs rm` on standard input and deletes in other languages |
| No downloaded script goes straight into a shell | [`remote-script-pipe-shell`](https://github.com/melodic-software/standards/blob/main/components/ast-grep/README.md#banned-commands): `curl` or `wget` in one pipeline with a shell, `python`, `node`, `perl` or `ruby` that runs its input. `remote-script-pipe-powershell`: the output of `irm` or `iwr` in `iex`, on one line | Blocks | `bash <(curl …)`, `bash -c "$(curl …)"`, another interpreter, and a saved script that runs without a checksum |
| No bypassed hook, no kill by process name, no shared `/tmp` path | [`git-no-verify-in-automation`](https://github.com/melodic-software/standards/blob/main/components/ast-grep/README.md#banned-commands) checks Git's `--no-verify` and `LEFTHOOK=0` in assignments, container environment options and writes to `GITHUB_ENV`. [`broad-process-kill`](https://github.com/melodic-software/standards/blob/main/components/ast-grep/README.md#banned-commands) checks `killall` and `pkill` without a parent PID supplied by `-P` or `--parent`. `hardcoded-tmp-shell-write` checks a redirect, `mkdir`, `touch` or `tee` to `/tmp/<name>` in shell files, workflows and actions | Blocks | `git commit -n` and other skip variables, a kill of what `pgrep` finds, other commands that write to `/tmp` |
| No machine-specific data in a shared file | The [home folder rule](https://github.com/melodic-software/standards/blob/main/components/lefthook/guardrails/README.md#the-home-folder-rule): the home folder of one person, in the [content scan](https://github.com/melodic-software/standards/blob/main/components/lefthook/guardrails/README.md#what-the-scan-leaves-out) of commits and pushes, and in `check-machine-paths` of `ci-workflows` for all tracked text files | Blocks, except in exempt paths | User names, host names, checkout, drive or install paths outside a home folder, and the exempt or unread files |
| No committed secret | [Gitleaks](https://github.com/melodic-software/standards/blob/main/components/gitleaks/README.md#two-layers) and the content scan: known secret patterns | Blocks, except in exempt paths and verified false positives | A secret without a known pattern, files that the scan did not read, and secrets in logs and comments |
| Switches and organization variables follow one naming and value rule | `switch-numeric-boolean`: `0`, `1`, `on`, `off`, `yes` and `no` as values. `switch-inverted-polarity`: a comparison with `'false'` in workflows and actions. `org-var-vendor-leak`: `vars.<VENDOR>_*` | Blocks | Any other name or polarity, and a switch that other code reads |
| Labels come from `github-iac` | [`adhoc-gh-label-create`](https://github.com/melodic-software/standards/blob/main/components/ast-grep/README.md#banned-commands): `gh label create` | Blocks | A label made through the API or on the website |
| A job names a runner role | `floating-runner-latest`: `*-latest` labels in workflows. `check-runner-roles`: the [runner selection](https://github.com/melodic-software/standards/blob/main/standards/engineering/github-actions-workflows.md#runner-selection), with its exceptions | Blocks | Whether the role fits the work and its credentials |
| Pull requests and issues follow their contract | [Pull requests](https://github.com/melodic-software/standards/blob/main/components/pr-convention-policy/README.md): title, blocking labels, issue link and sections. [Issues](https://github.com/melodic-software/standards/blob/main/components/issue-body-contract/README.md): generated templates, two literal bans for YAML forms that a repository adds, and [`issue-title-bracket-prefix`](https://github.com/melodic-software/standards/blob/main/components/ast-grep/README.md#banned-commands) on the titles that scripts write | Pull requests: all of it blocks, unless the repository sets `linkageMode` to `advisory` or `off` for the issue link and the sections | Whether the text is true and complete, and an issue that is filed without a template |
| Instruction files stay small; suppressions carry a reason | [`context-budget` and `no-suppression-growth`](https://github.com/melodic-software/standards/blob/main/components/policy-ratchets/README.md#rules) | Line limits for `AGENTS.md` and the root `CLAUDE.md` block, and so do a `maxLines` or `maxBytes` that a repository sets for one path. The shared size budgets in KB and the shared line limit for prompts are advisory. A new suppression blocks only in a run with a base or on staged files | Whether each instruction earns its place, and whether a reason is true |

### Promotable

Before one of these blocks, correct what it finds in the repositories that run it. Counts change daily, so they belong in the pull request or issue of the promotion.

| Rule | Target |
|---|---|
| A JavaScript or TypeScript wait has a limit | ast-grep, the shape of the shell rule |
| A recursive delete guards its variable in every `.sh` and `.bash` file | wider `files` for `rm-unguarded-variable-path` |
| `npx` runs only with `--no` | literal ban |

### Judgment-based

| Rule | Why no check decides it |
|---|---|
| Prefer an event to polling | whether the other side sends an event is not in the code, and `setInterval` also drives clocks, heartbeats and rendering |
| Ask first, never reshape a denied command, check for peers, stay in scope | they govern a session, not a file |
| Repository settings are code | a click leaves nothing in a diff |
| Keep hooks within their budget | the time depends on the machine; [check placement](https://github.com/melodic-software/standards/blob/main/standards/engineering/check-placement.md) measures it |
| One source of truth, simpler code, evidence before claims | meaning and fit |
| Outside data is validated before use | A rule sees where data is parsed, not whether a check follows. In the [trial for TypeScript](https://github.com/melodic-software/standards/blob/main/components/biome/README.md) 10 of 30 findings were real. Python, Go and C# were not tried, because their rules have the same limit. Decide again when a rule can follow the data |
| Application code shares no state | In the [trial for TypeScript](https://github.com/melodic-software/standards/blob/main/components/biome/README.md) about 2 of 30 findings were real. On 2027-01-01 the 211 Python files had no `global` statement (collections that change in place and `functools.cache` were not counted), a sample of the Go variables at package level held only fixed lists, patterns and errors, and a search of the C# projects found one static field that can change. Decide again when shared state causes a fault on `main` |
| Logic is free of side effects | Only the repository knows its layers. Once it names them, a rule keeps their imports apart: [TypeScript](https://github.com/melodic-software/standards/blob/main/components/biome/README.md#import-boundaries), [Go](https://github.com/melodic-software/standards/blob/main/components/go-analysis/README.md#analyzer-policy), [C#](https://github.com/melodic-software/standards/blob/main/components/dotnet-analysis/README.md#vertical-slice-architecture-tests-and-test-naming). Python has no such rule, because its files are scripts without layers. Decide again when a Python program gets layers |
| A setup script can run twice | Which scripts must allow it is not in the code, and a general test needs a throwaway machine for each one. Seven repositories had one fix of this kind from October to December 2026. Decide again at the next such fault on `main` |
| Pull requests stay small | A limit of 1,000 added lines, generated files not counted, would have stopped about one pull request in ten in the 30 days to 2026-12-30, and by their titles only 13 of 30 of them mixed several topics. Later fixes for each added line did not rise with size. Decide again when a fault on `main` is traced to a pull request that was too large to review |
| Tests fail when the code is wrong ([mutation testing](https://github.com/melodic-software/standards/blob/main/guidance/correctness/test-effectiveness.md)), and complex code has tests (the CRAP index) | On 20 past pull requests of `tools`, one judge found 33 of 49 mutant findings worth a test (67 %, fallow 4.1.0, 2026-12-30), and CRAP named only one more useful function in ten than complexity or coverage alone. Decide again when a tool that reports only changed lines reaches 9 useful findings in 10 |
