# Keep shared code in one home, and reference it at a recorded commit

Synced copies drift, hide the canonical file to fix, and turn one change into a pull request in every consumer. Each shared file therefore lives in one home repository ([Ownership boundaries](../../README.md#ownership-boundaries)), and consumers record a commit on that home's default branch and fetch the file into a Git-ignored directory. Apply the first option that fits:

1. A platform feature.
2. A module in the same repository.
3. A reference at a recorded default-branch commit (because [a commit ID can name unreviewed work](../../components/runner-policy/THREAT-MODEL.md#threats-controls-and-evidence)); failed fetches fail the job closed.
4. A copy, only for categories below.

## Files that may be copied

Only files a tool, editor, host or GitHub reads before any fetch—plus `shared-files.mjs` itself (which holds no shared logic and fails CI on drift), tiny sibling data files/`workflow-yaml.mjs`, `pages-publish`, and the pure-vendor-module check synced to `ci-workflows`/`azure-iac`—may be copied. [`copied-files.mjs`](../../distribution/copied-files.mjs) is the canonical path list; CI rejects unlisted copies and stale entries. It includes the analyzer settings in `eng/dotnet-analysis`, because MSBuild and the compiler read them inside the repository during every build; `SonarLint.xml` is one of them, because the analyzer package takes rule parameters [from an additional file of that name](https://github.com/SonarSource/sonar-dotnet/blob/master/README.md#configuring-rules). Coincidental lookalikes ([consolidation tests](../../standards/engineering/reference-dont-duplicate.md#consolidation-doctrine-key-tests)) and 1–2 sentence safety rules are exempt.

## Considered options

- **Sync every shared file byte for byte:** copies lag until every downstream PR merges.
- **Patch or merge copies on sync:** silent divergence.
- **Publish packages:** release and version-bump overhead for a few internal consumers.
- **Merge repositories:** removes few copies and mixes private code into public repos.
- **Follow default branch everywhere:** one bad merge immediately reaches shipped and privileged code.

## Consequences

- New copied files require amending this decision and [`copied-files.mjs`](../../distribution/copied-files.mjs).
- Remaining copies are either byte-for-byte managed (hand edits fail CI; local extensions go in layered files) or wholly locally owned.
- Rules and CI checks read from `main` still float, like [reusable workflows](0010-let-our-own-and-official-vendor-actions-float-and-pin-the-rest.md), and fresh clones need one fetch before running referenced code.
