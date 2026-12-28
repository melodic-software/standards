# Keep shared code in one home, and reference it at a recorded commit

A synced copy drifts, hides which file to fix, and turns one change into a pull request in every repository that has it. So each shared file has one home repository ([Ownership boundaries](../../README.md#ownership-boundaries)), and other repositories record a commit of that home and fetch the file into a folder that Git ignores. Use the first of these that fits:

1. A platform feature.
2. A module in the same repository.
3. A reference at a recorded commit.
4. A copy, only of a file named below.

The commit must be on the home repository's default branch, because [a commit ID can also name unreviewed work](../../components/runner-policy/THREAT-MODEL.md#threats-controls-and-evidence). A failed fetch stops the job, so no check is skipped.

## Files that may be copied

GitHub or a tool reads these only from inside each repository: workflow callers (the small files that start a shared workflow), `.editorconfig`, `.gitattributes`, `lefthook.yml`, `.node-version`, `.npmrc`, `dependabot.yml`, `global.json` and `nuget.config`.

One more file is copied because nothing can be fetched without it: `shared-files.mjs`, the starter that fetches the shared files a repository names. It holds no shared logic, and CI fails when a copy differs from the original.

A reference does not work for these:

- **The [.NET analysis files](../../components/dotnet-analysis/README.md) and the lint configs** of Biome, TypeScript, Ruff, golangci-lint, markdownlint and PSScriptAnalyzer. A tool, an editor or an agent reads them in a fresh clone, before anything is fetched. Trials with fresh clones showed it: without the fetch, Biome reports a missing file and MSBuild stops with `MSB4019`.
- **The issue forms and the pull request template.** GitHub reads them only inside `.github`, and the [contract](../../components/issue-body-contract/README.md) that checks them is here.
- **Small data files that a shared action, a build or a script reads beside its own code**, and the [workflow YAML reader](../../components/github-actions-conventions/workflow-yaml.mjs). A fetch would add a network call to every job or machine that uses them, to save one file.
- **The `pages-publish` command.** A machine needs it when its settings are applied, also without a network.

The check for pure vendor modules is copied to `ci-workflows` and `azure-iac`. The sync delivers it, so a pull request that changes the settings parser cannot also change the check that judges it.

[`copied-files.mjs`](../../distribution/copied-files.mjs) lists every one by its path. CI refuses a copy of any other file, and an entry that is no longer copied.

Not counted as copies: code that only [looks alike by coincidence](../../standards/engineering/reference-dont-duplicate.md#consolidation-doctrine-key-tests), and a safety rule of one or two sentences that must hold even if nobody opens a link.

## Considered options

- **Sync every shared file byte for byte.** Earlier approach; copies match only after a pull request in each repository.
- **Patch a copy, or merge parts of it at sync.** It diverges silently.
- **Publish packages.** Adds releases and version bumps for a few consumers; a recorded commit delivers the same files.
- **Merge the repositories.** Removes few copies, and private code cannot move into a public repository.
- **Follow the default branch everywhere.** One bad merge would reach shipped and privileged code at once.

## Consequences

- Only the files named above are copied to a new repository. A new file joins them only with a change to this decision.
- Synced code not named above moves step by step: to a reference, or, when one repository alone uses it, to a home there.
- A remaining copy is byte for byte or wholly locally owned. A hand edit to a managed copy fails the pull request; local extensions go in separate files where the tool layers them.
- Rules and checks that CI reads from `main` of this repository still do, like [our reusable workflows](0010-let-our-own-and-official-vendor-actions-float-and-pin-the-rest.md). A merge reaches every reader at once, and so does a broken one.
- A fresh clone needs one fetch before it can run referenced code.
