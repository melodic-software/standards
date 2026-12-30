# Literal-ban policy

Declarative organization policy (`policy.json`) and zero-dependency scanner promoting recurring prose-only operational rules into deterministic checks with root-cause-fixing messages ([enforceability tiers](../../standards/engineering/enforceability-tiers.md)).

## Usage

```sh
node components/literal-ban-policy/check-literal-bans.mjs --root .
```

The pre-commit hook of a repository that does not run [`policy-ratchets`](../policy-ratchets/README.md) adds `--base HEAD --files <staged files>`, which leaves out the findings that those files already have in the last commit. During a merge it also adds `--base MERGE_HEAD`.

[`model-version.json`](model-version.json) holds one more rule in a policy of its own, for model names with a version. `npm run lint:literal-ban-policy` runs both. The rule is not in `policy.json`, because `melodic-software/claude-code-plugins` runs that file from `main` over all lines and still has such names. [`policy-ratchets`](../policy-ratchets/README.md) applies the same rule to the names that a change adds, in every repository that runs it.

[`policy-ratchets`](../policy-ratchets/README.md) applies `policy.json` in every repository that runs it. By default each finding blocks, in the commit hook also an old one in a staged file; its `mode` and `bannedLiterals` settings can make the findings advisory.

## How a rule reads a file

A rule reads the files that its `pathGlobs` name and its `excludeGlobs` do not. Globs are case-sensitive. A rule has a `pattern` or an `analyzer`.

- **`pattern`** is a regular expression for one line, or for the lines that a `\` at the end joins. A line that is only a comment is left out.
- **`analyzer`** names a [statement analyzer](lib/statement-analyzers.mjs) that reads the same lines as a pattern or a [shell analyzer](lib/shell-analyzers.mjs) that reads parsed commands. The [scanner](check-literal-bans.mjs) and [policy ratchets](../policy-ratchets/lib/org-literal-rules.mjs) batch applicable rules so each file is parsed once per revision.

The shell analyzers read commands in the following places.

- [`lib/shell-sources.mjs`](lib/shell-sources.mjs) reads `jobs.<id>.steps[*].run` in workflows and `runs.steps[*].run` in composite actions. A fragment with a top-level `steps:` list uses `steps[*].run`. A `run` key in `env` or `with` is data. The step's `shell` or the job or workflow default selects PowerShell. Without an explicit shell, a Windows runner defaults to PowerShell. A step shared through an alias is read once per shell.
- Among files matched by a rule's globs, the analyzers read scripts ending in `.sh`, `.bash`, `.dash`, `.zsh`, `.ksh`, `.ps1`, `.psm1` or `.psd1` in any letter case, and extensionless scripts unless their first line names another language. The script globs for `rm-unguarded-variable-path` match only `*.sh` and `*.bash`, so they skip `clean.SH`, `clean.zsh` and `clean`.
- Nested commands include `$(…)`, `<(…)`, `trap`, `eval`, `bash -c`, `su -c`, `runuser`, `flock -c`, `find -exec`, `ssh` and a single command string passed to `watch` without `--exec`. The analyzers read PowerShell strings passed to `iex`, `Invoke-Expression` and the `-Command` option of `pwsh` or `powershell`, including abbreviations such as `-c`.
- The analyzers follow Docker and Podman `create`, `exec` and `run`, plus `exec` and `run` in `docker compose`, `podman compose` and `docker-compose`. They also follow `kubectl exec`, `kubectl run … --`, `kubectl debug … --` and `wsl`. [Enforceability tiers](../../standards/engineering/enforceability-tiers.md#where-each-recurring-rule-is-enforced) gives examples of launchers and arguments left to review.
- A shell can read a here-document or here-string as its standard input, directly or through a filter such as `cat`, `tee` or `sed`. Bash also runs the `$(…)` in a here-document whose delimiter has no quotes.

[`lib/yaml-reader.mjs`](lib/yaml-reader.mjs) reads the workflows, because consumers run this scanner from a checkout without `node_modules`. [`shell-sources.test.mjs`](shell-sources.test.mjs) compares it with the `yaml` package.

## Adding a rule

[`policy.schema.json`](policy.schema.json) describes the fields. The scanner also refuses what a schema cannot express: a second rule with the same `id`, and a `pattern` with `flags` that JavaScript cannot compile, such as an open bracket, a repeated flag, or `u` together with `v`.

`melodic-software/claude-code-plugins` runs `policy.json` from `main` over all lines, and an exception for a rule that `main` does not have yet is an error. So first correct what the new rule finds there, then merge the rule. Never name a file of one repository in `excludeGlobs`: it would be exempt in every repository.

## Exceptions

For a rule of `policy.json`:

- In a workflow or action file, which may hold no comments: an entry in `checks.ratchets.bannedLiteralExceptions` of `automation.json`, described in the [`policy-ratchets` README](../policy-ratchets/README.md#rules). This command reads it too: from the commit of `--base`, or from the working tree without `--base`.
- In any other file: that entry, or `literal-ban: allow <rule-id> <category>: <why>` on the line or directly above it. The [`no-suppression-growth`](../policy-ratchets/README.md#rules) ratchet blocks a new one without a category and a reason.

`internal-version-qualifier` judges the file name, so only an entry can except it.

An entry that the `policy-ratchets` refuse, such as one without a category or a link, is an error here too; at the commit of `--base` it excepts nothing, and the other entries still count.

For `model-version`, only the comment counts, and not in a workflow or action file: there, move the name to a script that the workflow calls.

`org-var-vendor-leak` permits canonical per-provider kill switches (`*_PROVIDER_DISABLED`) and temporarily exempts `vars.CLAUDE_EVALS_DISABLED` as a baseline exception until `claude-code-plugins` and `github-iac` migrate that switch.

`switch-inverted-polarity` bans inverted comparisons against `'false'` on `*_DISABLED` (`== 'false'`, `!= 'false'`) and `*_ENABLED` (`== 'false'`) Actions variables in `.github/workflows/*.{yml,yaml}` so switches use affirmative fail-closed checks (`== 'true'` for `*_ENABLED`, `!= 'true'` for `*_DISABLED`), while carrying the same `vars.CLAUDE_EVALS_DISABLED` baseline exception until that switch migrates.

## Artifact branches

`legacy-artifact-branch-ref`: attach sanitized logs, reports and verification bundles to the issue as native [Issue Artifacts](https://docs.github.com/en/issues/tracking-your-work-with-issues/using-issues/using-artifacts-with-issues), never on a Git branch that exists only to hold them.

## Shell rules

`rm-unguarded-variable-path` reports only a variable with more path after it, because only there does an empty value reach another folder: `rm -rf "$work"` deletes nothing when `work` is empty. ShellCheck reports this only for `/*` and system folders ([SC2115](https://www.shellcheck.net/wiki/SC2115)). [Bash](https://www.gnu.org/software/bash/manual/html_node/Shell-Parameter-Expansion.html) stops on an empty `${work:?}` and replaces it in `${work:-/srv/scratch}`, so both pass; `${work?}`, `${work-/srv/scratch}`, `${work:-}`, `${work:-$other}` and `${work:+$work}` can still be empty, and so can a command substitution. The rule trusts `GITHUB_WORKSPACE` and `RUNNER_TEMP`, which [the runner always sets](https://docs.github.com/en/actions/reference/workflows-and-actions/variables#default-environment-variables), only in the commands that a `run` step itself executes, and not after the step assigns or unsets them or in the child shell of `env -i`, `env -u`, `sudo` or an assignment in front. After `export -n` only a child shell loses them, and a change inside `( … )` or one stage of a pipeline ends there. In `env -i rm -rf "$RUNNER_TEMP/cache"` the step expands the path before `env` runs, so that passes. A script, a here-document and a command for `ssh` or a container can run elsewhere, so there they need a guard. In a here-document whose delimiter has no quotes, the step itself writes the path into the text, so an unescaped `$RUNNER_TEMP` passes there and `\$RUNNER_TEMP` does not.

The following rules report the command's first line, even when its options continue on another line.

- `adhoc-gh-label-create` reports `gh label create`.
- `issue-title-bracket-prefix` checks the `--title` or `-t` argument of `gh issue create` for a leading tag such as `[CI]`.
- `raw-git-push-force` reports `git push --force` and short options containing `f`, such as `-uf`. Option values and operands after `--` do not count as flags.
- `git-no-verify-in-automation` reports the Git option `--no-verify`, PowerShell's `$env:LEFTHOOK = 0` and `LEFTHOOK=0` in assignments, writes to `GITHUB_ENV` and container environment options.
- `broad-process-kill` reports `killall` and any `pkill` without a parent PID supplied by `-P` or `--parent`.

`git-push-unpinned-force` accepts a [lease](https://git-scm.com/docs/git-push#Documentation/git-push.txt---force-with-leaserefnameexpect) only as `<branch>:<sha>` with the 40 characters of a SHA, `$sha`, `${sha}` or `${sha:?}`. Any other expansion, such as `${sha:0:7}` or `${sha:-HEAD}`, can yield something that is no full SHA. The rule also reports a `+` refspec, but not a `+` in the value of an option. Whether that variable holds the SHA from the start of the rewrite stays with review.

`remote-script-pipe-shell` reports a shell or interpreter only when it runs what it reads from the pipe: `curl … | python3 -c '…'` and `curl … | bash summarize.sh` read data. In PowerShell, both `(iwr $url).Content | iex` and `irm ($base + '/a.ps1') | iex` pass the download to the interpreter. A stage that writes its output to a file, as in `curl … | cat >log | sh`, sends nothing further down the pipe. The commands inside `bash -c '…'`, `{ … }`, `( … )` and `>(…)` decide what those pass on: `curl … | bash -c 'cat >/dev/null' | sh` passes and `curl … | bash -c 'cat' | sh` does not. A here-document follows the same path: `cat <<'EOF' | bash` runs its text, and `cat >log <<'EOF' | bash` does not.

Machine-specific paths have no rule here, because the [home folder rule](../lefthook/guardrails/README.md#the-home-folder-rule) finds them.

## Admission evidence

- **Live consumers:** every repository that runs the `policy-ratchets` check of `melodic-software/ci-workflows`; `melodic-software/claude-code-plugins`, whose required checks also run the command above; and `melodic-software/standards` (`check-policies` in `.github/workflows/pr-require-checks.yml`).
- **Owner and outcome:** Owned by `melodic-software/standards`. Eliminates recurring LLM review findings on deterministic org-policy bans by failing fast with the owning API or command fix. Rollback removes the directory and the `package.json` / CI entries.
- **Delivery boundary:** Org-policy JSON catalog and zero-dependency Node ESM runner owned in `standards`; Claude Code plugins stay in `claude-code-plugins`.
- **Alternatives and overlap:** Covers org-specific operational literals (`actions/cache@v[1-5]`, `gh actions-lock` without `--no-narrow`, `gh label create`, `eval: run`, `_No response_`, numeric switch values) that generic linters (`actionlint`, `shellcheck`, `biome`) do not know.
- **Operational fit:** Read-only, with no network calls.
- **Upstream health & legal/security fit:** First-party Node standard-library script with zero third-party dependencies.
- **Update path:** Maintained in-repo; no external dependency root.
- **Verification:** `check-literal-bans.test.mjs` fires every rule and checks the allow comments. `shell-rules.test.mjs` checks the shell spellings and the time budget, and `shell-sources.test.mjs` what is read from a workflow. `components/policy-ratchets/org-literal-rules.test.mjs` applies the fix that each message names and asserts that the finding clears.

## Enforcement rollout

**Blocking** in every repository.
