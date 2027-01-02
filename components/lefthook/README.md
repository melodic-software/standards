# Lefthook v2 SRP Remotes

Shared Lefthook v2 configuration, loaded through [remotes](https://lefthook.dev/configuration/remotes/). The sync sends the root [`lefthook.yml`](../../lefthook.yml) to every repository. It lists `default.yaml`, which brings every shared hook.

A repository puts its own jobs in `.lefthook/repository.yml`. The shared file names it under [`extends`](https://lefthook.dev/configuration/extends/), and Lefthook ignores the entry where the file does not exist:

```yaml
pre-commit:
  jobs:
    - name: look-at-files
      glob: "*.ts"
      run: node tools/look-at-files.ts {staged_files}
```

Lefthook merges it by hook and job name, before the shared hooks, so it can add a job, or an `exclude` to a shared job. It cannot change a value that a shared job sets. It can change a top-level setting of `lefthook.yml`. A repository with [Git LFS](https://git-lfs.com/) files must set [`skip_lfs: false`](https://lefthook.dev/configuration/skip_lfs/) there: with the shared `true`, a push succeeds without uploading them. Lefthook reads `remotes` in `lefthook.yml` only, so a repository that wants an opt-in slice from below must [own that file](../../distribution/ESCAPE-HATCHES.md#opting-a-repository-out-of-a-managed-component).

`parallel: true` runs the secret scan in parallel with the format and lint jobs. Without it they run sequentially.

`default.yaml` holds no jobs. It extends one slice per concern:

| Slice | Jobs | Changes files |
| --- | --- | --- |
| `security.yaml` | Secret scan (`gitleaks --staged --redact`) | No |
| `pipeline.yaml`, group `standards-format` | `shfmt`, `gofmt`, `biome check --write` without lint rules, `ruff format`, `tombi format`, `markdownlint-cli2 --fix`, `standards-lua` (`stylua` + `selene`) | Yes: rewrites staged files and stages them again |
| `pipeline.yaml`, group `standards-lint-unformatted` | `exec-bit`, [`markdown-existence`](../markdown-existence/README.md) (where `.github/markdown-existence.json` exists), `standards-psscriptanalyzer` (4-rule `Invoke-Formatter` check for up to 8 staged files + [custom PSScriptAnalyzer rules](../psscriptanalyzer/README.md#custom-rule)), `gdformat --check`, `gdlint`, `sqruff lint`, [`hadolint`](../hadolint/README.md), `jq` syntax (`jq`), [JSON Lines](lib/json-lines.mjs) (Node.js), Awk syntax and undefined functions (`gawk`), `systemd-analyze verify` for units and their drop-ins (only on Linux) | No |
| `pipeline.yaml`, group `standards-lint` | `editorconfig-checker`, `typos`, [`max-file-lines`](../max-file-lines/README.md), `yamllint`, `actionlint`, `shellcheck`, `biome check` without the formatter, [`ast-grep`](../ast-grep/README.md), [`policy-ratchets`](../policy-ratchets/README.md), `ruff check`, `complexipy`, [`ty`](../ty/README.md), [`golangci-lint`](../go-analysis/README.md#hooks), `tombi lint`, [literal bans](../literal-ban-policy/README.md), comment policy on changed lines from [the organization policy](../comment-policy/README.md#how-a-repository-takes-it) and `<conventions>/comment-policy.yaml`, secret and machine-path content scan | No |
| `guardrails-hooks.yaml` | Commit subject convention (`commit-msg`), [refused text](guardrails/README.md#refused-text) (`commit-msg` and `pre-commit`), secret and machine-path content scan, author-identity/commit-signature guard, and `standards-pre-push-preflight` (`gh preflight check --changed --profile=fast` skipping pre-commit-covered checks — leaving `comment-hygiene` and repo-wide `unwired-test` to CI and manual `gh preflight check --changed` — with the [hook budget](../check-defaults/README.md#git-hook-budget) as its advisory `GH_PREFLIGHT_BUDGET_MS`, failing when `gh-preflight` or a tool that a pushed file needs is missing) (`pre-push`) | No |

`pipeline.yaml` runs all format jobs in parallel, then all lint jobs in parallel, so a linter reads formatted files. The order is inside one job, `standards-pipeline`, so it also holds under `parallel: true`. When a job of the first group fails, the lint jobs do not run. The jobs of `standards-lint-unformatted` read files that no formatter rewrites, so they start in parallel with `standards-pipeline`. Lefthook stages the formatted files once, after every `pre-commit` job has finished ([`guard.go`](https://github.com/evilmartians/lefthook/blob/v2.3.3/internal/run/controller/guard.go)), not when the format group ends.

`standards-lua` runs in `pipeline.yaml` (`default.yaml`) inside `standards-format`, so the lint jobs read the formatted file too. It runs StyLua and then selene with the [shared Lua settings](../lua/README.md), because selene must read the formatted file. Excluding any of its tags skips both tools. It skips the files that `.gitattributes` marks `linguist-vendored` or `linguist-generated`, as CI does. `lua.yaml` remains as a standalone slice with the same job definition for repositories that take Lua without `default.yaml` (listing it beside `default.yaml` merges into one job without duplicating it).

`native-extras.yaml` is also opt-in, so `default.yaml` leaves it out. A repository whose contributors and CI runners install `zizmor` and `lychee` lists `components/lefthook/native-extras.yaml` beside `default.yaml` to run `standards-zizmor` (`zizmor --offline`) and `standards-lychee-offline` (`lychee --offline` layering this repository's and the consumer's `lychee.toml` per [Lychee](../lychee/README.md#defaults-extensions-and-overrides), plus `checks.runChecks.lycheeOfflineExclude` from `automation.json`) in parallel inside `standards-lint`.

`standards-pre-push-preflight` runs by default via `guardrails-hooks.yaml` (`default.yaml`), isolating non-`HEAD` or dirty pushes in a detached worktree and skipping checks covered by `pre-commit` so the hook budget goes to unique pre-push checks (`comment-hygiene` and repo-wide `unwired-test` still run in CI and manual `gh preflight check --changed`). It keeps `shellcheck`, because the pre-commit hook runs that [without the data-flow analysis](#shell-files), and `biome`, because the pre-commit hook leaves out the [rules that read other files](../biome/README.md#rules-that-read-other-files). It honors `STANDARDS_PRE_PUSH_PREFLIGHT_PROFILE`, `STANDARDS_PRE_PUSH_PREFLIGHT_ONLY`, and `STANDARDS_PRE_PUSH_PREFLIGHT_SKIP`.

`comment-lint.yaml` and `guardrails.yaml` hold only those jobs, for a repository that takes nothing else. `lefthook-slices.test.sh` fails when a job differs between these files and `default.yaml`.

The content scan and `standards-gitleaks` both look for secrets. Keep both: only the content scan finds a secret in a file with a NUL byte or a `-diff` attribute, in a lockfile, with low entropy, or behind a [cleared Gitleaks finding](../gitleaks/README.md).

`standards-zizmor` adds the `ignore` entries of the repository to the [shared configuration](../zizmor/README.md#defaults-extensions-and-overrides). It applies each entry to the whole workflow file; CI applies it to the exact line or step, and refuses an entry for a rule other than `dangerous-triggers` and `github-app`.

`standards-hadolint` checks the Dockerfile names that CI checks, but in any letter case, because Lefthook globs ignore case.

`standards-lint-awk` checks the syntax of `.awk` files with the same command as the `awk` check of `check-estate-extras` in ci-workflows. It also refuses a call of a function that no tracked `.awk` file defines, because `gawk` does not start such a program. It does not know which files a program loads together, so it accepts a function that any of them defines. It refuses a function that only an `@load` library or an Awk program inside another file defines.

`standards-lint-systemd` checks `.service`, `.socket`, `.timer` and `.slice` files with the same command as the `systemd` check of `check-estate-extras` in ci-workflows, and their drop-ins (`<unit>.d/*.conf`, and `service.d/*.conf` for every unit of a type). It judges a drop-in together with the unit in the folder beside it, also when only one of the two is staged. Without a unit there, such as for one that the distribution ships, it judges the drop-in on a stand-in unit: it finds each wrong section, key and value, but not a conflict with a setting of the real unit. Like the check in CI, it ignores a program or service that this machine does not have, and every line that names neither the staged file nor a drop-in of the staged unit, such as a mistake in the service of a staged socket. It fails when `systemd-analyze` itself cannot start. Elsewhere than on Linux it prints that it is skipped.

`standards-literal-ban` reports only findings that the last commit does not hold in the same file, nor `MERGE_HEAD` during a merge. A renamed file has no earlier version, so all its findings block. Where `standards-policy-ratchets` runs, that hook applies the same rules, except in the folders of `LITERAL_SKIPPED_PATH_RE` in [`repository-paths.mjs`](../literal-ban-policy/lib/repository-paths.mjs), such as `vendor/`. So `standards-literal-ban` checks only those folders there. It checks all staged files in a repository without an `automation.json`, or with `checks.runChecks.policyRatchets: false`.

## Setup on a fresh clone

Where `package.json` has a `prepare` script, run `npm ci && npm run prepare`: `ignore-scripts=true` in `.npmrc` stops `npm ci` from installing the hooks. Everywhere else, run `lefthook install`. `repos-sync` from `melodic-software/dotfiles` runs `lefthook install` in the clones under the ghq root.

## Missing tools

Every job except `standards-gitleaks` follows [`lib/missing-tool.sh`](lib/missing-tool.sh). An agent session (`CLAUDECODE=1` or `AI_AGENT` set) fails with what to install. At a commit, a person gets one notice and the job passes, because the push and CI check again. A push fails for everyone. `git -c checks.skipmissing=<tool>[,<tool>] commit` (or `push`) skips the jobs of a tool that is missing.

`standards-pre-push-preflight` also fails when a check of `gh-preflight` lacks a tool that a pushed file needs. `STANDARDS_PRE_PUSH_PREFLIGHT_SKIP` replaces the list of checks to leave out, so it must repeat the default list in [`lib/pre-push-preflight.sh`](lib/pre-push-preflight.sh).

The secret scans are stricter:

- `standards-gitleaks` fails for everyone without `gitleaks`, whatever `checks.skipmissing` says.
- The guardrails content scan also fails for everyone without `gitleaks`, whatever `checks.skipmissing` says, and an agent cannot skip it when `bash` is missing.

## Same verdict as CI

- `standards-yamllint`, `standards-ast-grep` and `standards-hadolint` read their rules only from this repository, as CI does: a `.yamllint.yaml`, `sgconfig.yaml` or `.hadolint.yaml` in the consumer has no effect. `standards-lint-sql` reads the `.sqruff` of the consumer, for example for the dialect, and [`sqruff.cfg`](sqruff.cfg) overrides it. For the first three, `standards-complexipy` and the TOML, GDScript, SQL and jq hooks, [`lib/static-analysis-scope.mjs`](lib/static-analysis-scope.mjs) leaves out the files that CI leaves out, among them those under `checks.staticAnalysis.tools.<tool>.exclude` in `automation.json`. [`lib/static-analysis-skipped-folders.json`](lib/static-analysis-skipped-folders.json) lists the folders that both skip: the [ci-workflows `check-static-analysis` action](https://github.com/melodic-software/ci-workflows/blob/main/.github/actions/check-static-analysis/action.yml) reads that file too. An `exclude` entry with a `rule` leaves the file in: `standards-ast-grep` drops only the findings of that rule, as CI does, and the others are stricter than CI, because they ignore the entry and apply every rule.
- These hooks, `standards-psscriptanalyzer`, `standards-lint-js`, `standards-format-js` and `standards-policy-ratchets` read `automation.json` as staged and as committed in `HEAD`, and the stricter one applies. Where the root has none, they read `.github/automation.json`. So an exclusion, a looser mode or a switched-off check needs a commit of its own before the change that relies on it.
- `standards-complexipy` limits the cognitive complexity of a Python function to the value in [`complexipy.toml`](../complexipy/complexipy.toml), as CI does; a complexipy setting in the consumer has no effect. It compares the staged content with `HEAD` and, in a merge, `MERGE_HEAD`, and refuses only a function that is new or worse than on each of them. It does no rename detection; CI does. Both check only `.py` files: complexipy finds nothing in notebooks, and a `.pyi` stub holds no logic.
- `standards-ast-grep` and `standards-psscriptanalyzer` compare each staged file with `HEAD` and, in a merge, `MERGE_HEAD`, and report increases per rule. The [ast-grep gate](../ast-grep/README.md) and [PowerShell rule folder](../psscriptanalyzer/README.md#custom-rule) determine which increases fail the hook.
- `standards-psscriptanalyzer` checks the four formatting rules (`PSUseConsistentIndentation`, `PSUseConsistentWhitespace`, `PSPlaceOpenBrace`, `PSPlaceCloseBrace`) via `Invoke-Formatter` in memory in the same `pwsh` process for up to 8 staged files alongside the custom rules (without rewriting files, so it runs in `standards-lint-unformatted` in parallel with `standards-pipeline`); larger commits defer formatting to pre-push and CI so commit latency stays inside the hook budget. Full built-in rules and syntax errors stay in CI. As in CI, it has no mode, reads the folders that the other tools skip, and takes an exclusion only once `automation.json` is committed with it.
- `standards-lint-js` does the same with Biome errors and warnings where the [Biome mode](../biome/README.md) is `auto`, and says how many existing findings it left out. In `enforcing` mode it refuses every error and warning in a staged file.
- `standards-policy-ratchets` runs in a repository with one of these two files. It judges the staged content against `HEAD`, and in a merge it fails only on what is new against both `HEAD` and `MERGE_HEAD`. It counts suppressions per rule against the merge base with `origin/HEAD` too, as CI does, so one may come back; the "Suppressions" rule in the [policy ratchets README](../policy-ratchets/README.md#rules) says when a removed one offsets a new one. An entry that a later commit puts under the reason of another entry still stops the commit, although CI cannot see that when the branch wrote the reason. `checks.runChecks.policyRatchets: false` switches it off, and the mode comes from `checks.ratchets.mode`, as in CI. The `unwired-test` rule reads the whole repository, which takes too long for a hook, so it runs only in CI.
- `standards-format-markdown` leaves out what `.gitignore` names, as CI does. It asks Git about the staged files only, because `gitignore: true` in the shared config makes markdownlint-cli2 search the whole repository.
- `standards-editorconfig` skips the paths under `checks.runChecks.editorconfigExclude` in `automation.json`, so a repository needs no `.editorconfig-checker.json` for them.
- `standards-comment-lint` caps local added candidate lines via `STANDARDS_COMMENT_LINT_MAX_LINES` (default `5000`; `0` = unlimited) and emits a deferral notice above the cap; the CI entry point (`comment-lint-ci.sh`) sets `STANDARDS_COMMENT_LINT_MAX_LINES=0` so CI always judges the full diff.
- `standards-hadolint` and `standards-lint-toml` refuse a finding of any level, because CI counts each one.
- The TOML hooks read the repository's own tombi configuration, but no tombi settings or cached schemas of the user, because CI has none. When a repository has no tombi configuration, `standards-lint-toml` loads the offline schemas in [`components/tombi/`](../tombi/README.md).
- `standards-lint-sql`, `standards-lint-gdscript`, `standards-format-gdscript` and `standards-lint-jq` refuse every finding in a staged file. CI [refuses only what a change adds](https://github.com/melodic-software/ci-workflows/blob/main/.github/actions/check-static-analysis/action.yml), so existing findings turn up when somebody edits the file.
- `gdformat` indents with tabs, so a repository with GDScript sets `indent_style = tab` for `*.gd` in its `.editorconfig`.
- C# formatting stays in CI. The fastest documented form, `dotnet format whitespace --folder --include <file>`, took a median of 4.3 seconds for one file of a repository with 600 C# files, on a busy machine where all the other hooks together took 1.8. That is more than the whole [hook budget](../check-defaults/README.md#git-hook-budget). It also skips the import order that CI checks.
- `standards-ty` checks the staged files with the same settings as CI. A change that breaks another file of the push shows at push, where `gh preflight` checks all changed files together if [its conditions](../ty/README.md#consumption) hold, or in CI. The job installs no packages: it only warns about an import of a pinned package that is not in `.venv`, and CI checks that import.
- Type checking of TypeScript and C# stays in CI, because it does not fit the hook budget.

## Shell files

The shell jobs check `*.sh`, `*.bash`, and files with no extension whose first line is an `sh`, `bash` or `dash` shebang or a `# shellcheck shell=` directive for one of the three. [`lib/shell-files.sh`](lib/shell-files.sh) holds that rule, and the ci-workflows `shellcheck` and `shfmt` actions read it from there. It looks at the first 256 bytes only, because Linux reads no more of a shebang. The `-extensionless` jobs need `glob_matcher: doublestar` to reach a folder with a dot in its name.

To keep a normal commit within the hook budget, `standards-lint-shell` checks the staged scripts in parallel and turns off ShellCheck's [dataflow analysis](https://github.com/koalaman/shellcheck/blob/master/shellcheck.1.md) (`--extended-analysis=false`), which about halves its CPU time. A script that fails this quick check is checked again with the full analysis, and only that result counts. The pre-push hook runs the full analysis on the changed scripts and CI on every script, so a finding such as SC2317 (unreachable command) can show first there.

## Extensibility and Overrides

- Every slice declares **zero top-level keys** and **zero `skip:`** rules, so the settings of
  `lefthook.yml` and `.lefthook/repository.yml` count.
- Every job carries a stable `name:` and granular `tags:` (`security`, `format`, `lint`,
  `comments`, `comment-lint`, `guardrails`, `commit-msg`, `content-scan`, `commit-identity`,
  `shell`, `go`, `js`, `python`, `toml`, `gdscript`, `sql`, `docker`, `jq`, `systemd`, `lua`, `powershell`,
  `markdown`, `actions`, `yaml`, `spelling`, `editorconfig`, `exec-bit`, `max-file-lines`, `policy-ratchets`, and tool names).
- `exclude_tags` under the hook (`pre-commit: { exclude_tags: [typos] }`; at the top level it does nothing), in the repository's `.lefthook/repository.yml` or in an untracked `lefthook-local.yml`, skips jobs by tag or by job name, also inside the groups. A list in `lefthook-local.yml` replaces the one in `.lefthook/repository.yml`, so repeat the entries that must stay skipped.
- To change one job of `pipeline.yaml` or a `commit-msg` job (group `standards-commit-msg`), repeat the names of the groups around it, because Lefthook merges jobs by name level by level. A job listed directly under `jobs` does not reach the shared one, and the commit fails because that job has no script:

  ```yaml
  pre-commit:
    jobs:
      - name: standards-pipeline
        group:
          jobs:
            - name: standards-format
              group:
                jobs:
                  - name: standards-format-markdown
                    exclude:
                      - "repos/*.md"
  ```

  `lefthook validate` (2.3.3) fails on such an entry, because it checks each file before the merge and the entry alone has no script. The hooks still run. `lefthook dump` prints the merged jobs.

  To change a job of `standards-lint`, list `- name: standards-format` above the `standards-lint` entry, even when nothing in it changes. Lefthook runs the groups in the order in which your file names them and puts the others after them, so without that line the lint jobs run before the format jobs.

  This can only add a key that the shared job does not set. When both set one, such as `exclude` on `standards-format-js` or `glob` on `standards-lint-shell`, Lefthook keeps the shared value and says nothing. To keep files out of such a job, use the tool's own configuration, which CI reads too, for example `files.includes` in `biome.json`. `pre-commit: exclude:` also works, but it takes the files out of every format and lint job.

- Scripts read the consumer's own root config when present (or layer via repeated
  `--config` for `markdownlint-cli2` and `typos`) and fall back to this repository's
  canonical configs in the fetched remote.
