# Keep shared code in one home, and reference it at a recorded commit

Synced copies drift, hide the canonical file, and turn one change into a PR per consumer. Each shared file lives in one home ([Ownership boundaries](../../README.md#ownership-boundaries)); apply the first option that fits: (1) a platform feature, (2) a same-repo module, (3) a recorded default-branch commit fetched into a Git-ignored directory (failing closed on fetch errors, because [a commit ID can name unreviewed work](../../components/workflow-contracts/THREAT-MODEL.md#threats-controls-and-evidence)), or (4) a copy.

Copies cover only files a tool, editor, host, or GitHub reads before any fetch—plus narrow exemptions in [`distribution/copied-files.mjs`](../../distribution/copied-files.mjs). Coincidental lookalikes ([consolidation tests](../../standards/engineering/reference-dont-duplicate.md#consolidation-doctrine-key-tests)) and 1–2 sentence safety rules are exempt.

## Considered options

- **Sync every file byte for byte:** copies lag until downstream PRs merge.
- **Patch or merge copies on sync:** silent divergence.
- **Publish packages:** release churn for a few internal consumers.
- **Merge repositories:** removes few copies and mixes private code into public repos.
- **Follow default branch everywhere:** one bad merge immediately reaches shipped and privileged code.

## Consequences

- New copies require amending this decision and [`distribution/copied-files.mjs`](../../distribution/copied-files.mjs).
- Remaining copies are byte-for-byte managed (hand edits fail CI) or wholly locally owned.
- Rules and CI checks from `main` still float, like [reusable workflows](0014-pin-actions-of-other-publishers-to-a-commit-and-let-our-own-follow-v1.md); fresh clones need one fetch first.

## Confirmation

Enforced by [`distribution/copied-files.mjs`](../../distribution/copied-files.mjs) and [`distribution/dest-paths.test.mjs`](../../distribution/dest-paths.test.mjs).
