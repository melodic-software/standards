# Check defaults

[`check-defaults.json`](check-defaults.json) says which checks `run-checks` runs in a repository that sets nothing, and in which mode static analysis runs: `staticAnalysis.mode`, unless `staticAnalysis.tools` names another mode for a tool. The keys of these settings are spelled as in `automation.json` under `checks`. The file also holds the [Git hook budget](#git-hook-budget). [`check-defaults.schema.json`](check-defaults.schema.json) lists every key and requires each one.

## Precedence

Highest first:

1. `options-json` in the calling workflow
2. the repository's `automation.json`
3. this file

So a repository states only what differs. In a pull request the stricter of the base branch and the change applies, as [ADR 0012 of `ci-workflows`](https://github.com/melodic-software/ci-workflows/blob/main/docs/adr/0012-judge-pull-request-checks-against-the-base-branch-settings.md) describes.

The [Git hook budget](#git-hook-budget) is not an option of `run-checks`, so for it only the last two places count.

`zizmor` and `managedFilesGuard` are not keys of the `automation.json` schema. Set them in the calling workflow with `options-json`. The input `run-managed-files-guard` only turns `managedFilesGuard` on. `managedFilesGuard` is off here because the repositories that receive synced files switch it on in their caller; the others have nothing to guard or run it in a job of its own.

## Git hook budget

`gitHookBudgetMs` holds one number for each Git hook, `pre-commit` and `pre-push`: the time in milliseconds that all jobs of this hook may take together. A repository can override the default of one hook or both in its `automation.json`. This example overrides `pre-push` and keeps the default of `pre-commit`:

```json
{ "checks": { "gitHookBudgetMs": { "pre-push": 5000 } } }
```

The working tree decides. `.github/automation.json` counts only when the root has no `automation.json`. A value that is not a whole number above 0 fails; it never falls back to the default. [Check placement](../../standards/engineering/check-placement.md#the-rules) says what to do when a hook takes longer.

A Bash script sources [`git-hook-budget.sh`](git-hook-budget.sh) and calls `read_git_hook_budget_ms <hook> <variable>` in the root of the repository that is being checked. It starts jq or Node once, and only when `automation.json` contains the key. When the value cannot be read, the function prints why and fails. Never add a fallback number.

## Performance regression

`performanceRegression` holds the numbers of the [performance regression](../performance-regression/README.md#verdict) check: how often a command is timed before and after a change, and which slowdown fails.

## What is not here

- **Ratchets:** the defaults of `checks.ratchets` are in [`policy.json`](../policy-ratchets/policy.json).
- **Detected checks:** `tsc`, `shfmt`, `psscriptanalyzer` and `dotnetFormat` have no fixed default. Each runs where the repository has the config or source files it needs.
- **`goTest`:** `run-checks` runs no Go tests. The key switches off only the check `go-test` of [`gh preflight`](../preflight-providers/README.md), which is on where a repository sets nothing.

## Delivery

No repository gets a copy. The action `resolve-run-checks-options` of `melodic-software/ci-workflows` downloads this repository and reads the file there, and the Biome pre-commit hooks read it in the checkout they run from. A change takes effect in every repository with its merge, and a key that the released action does not know fails the checks everywhere. So add support for a new check in `ci-workflows` first, and remove it there last.

## Language coverage registry

[`language-coverage.json`](language-coverage.json) decides for every tracked file: a check reads it, or it is excluded with a reason. [`language-coverage.schema.json`](language-coverage.schema.json) defines the format, and [`check-language-coverage.mjs`](check-language-coverage.mjs) enforces it: a file that is in neither group fails. The check prints how many files are checked, and how many are excluded for each reason.

- **`coveredLanguages`** names the formatter, linter, type or compiler check, dead-code scanner and suppression ratchet of each language. Where one is missing, its value is `{ "reason": "..." }`. The schema refuses a language that has no formatter, no linter and no type check: it belongs in `exclude`. A language whose tools read only the files of a project names the project file in `projectGlob`.
- **`exclude`** lists the files that need no check, as `globs` with a `reason`. The first entry that matches a file gives its reason. A type that a language covers cannot be excluded, but a single file of it can. An entry with `content` also tests the file: `empty` accepts only size 0, `binary` only content that `file` calls binary, a PDF under the name `.pdf`, or a Git LFS pointer, and `template` only a file whose rendered type is known.
- **`repositoryExclusions`** names the folders of one repository that hold data and no source, in the shape that [`max-file-lines`](../max-file-lines/README.md#policy-contract-policyjson) uses. A file in them may have any type, also an archive or an unknown one, but `executables` stay refused, and a file of a type that a check reads is judged as everywhere. A repository cannot add such an entry itself.
- **`binaries`** names the media types of executable artifacts and installers (`executables`), and of archives and compressed files (`archives`), as the program `file` reports them from the content. The check refuses such a file in every folder, also in `vendor/` and `fixtures/` and under another name, because nobody can review it. The same holds for binary data that `file` does not know, unless the name has a known type. An unmodified upstream release is listed in `exceptions` with its download URL, SHA-256 digest and reason; the check compares the digest.

A file that a repository excludes from a tool under `checks.staticAnalysis.tools.<tool>.exclude` in its `automation.json` counts as excluded, with the reason given there, also when another tool still reads it. An entry with a `rule` excludes one rule only, so the file counts as checked. Such an entry never lets an unknown type pass.

The same holds for a file that `files.includes` in the repository's Biome file excludes with `!`. An exclusion that the editor must know too belongs there. Its reason is the comment directly above the entry, in the form that [`no-suppression-growth`](../policy-ratchets/README.md) asks for. An entry without a reason fails once it excludes a tracked file. An override that switches off only the formatter or the linter leaves the file checked.

For Markdown, `ignores` in a `.markdownlint-cli2.jsonc` or `.markdownlint-cli2.yaml` counts in the same way, also in a folder. `markdownGlobs` and `markdownExtraGlobs` in `automation.json`, and `globs` in the markdownlint file, can hold no reason. So a Markdown file that one of them excludes fails, unless another entry excludes it with a reason. An exclusion of the link check alone changes nothing.

These cases need more than a known name:

- A name with a backslash, a control character or a byte that is not UTF-8 fails in every folder, because tools read it as another path.
- A template (`.tmpl`, or a file in `.chezmoitemplates/`) is judged by the extension that is left without all template extensions. Without one, it passes only when the shebang after its template actions names one of the `interpreters`, or when `exclude` lists its name. A part in `.chezmoitemplates/` needs no extension, because it renders no file of its own.
- A file without an extension counts as a symbolic link or a submodule only when Git stores it as one.
- A `.cs` or `.razor` file counts as checked only when its folder or a folder above it has a `.csproj`.
- A file without an extension that has a shebang or a `# shellcheck shell=` directive passes only when a language lists the named interpreter in `interpreters`. Only shell does, because only the shell checks, in the pre-commit hook and in CI, read the first line of a file. One formatter and one linter must read such a file in the pre-commit hook; the other tools that the language names, such as ast-grep, may read only its extensions.
