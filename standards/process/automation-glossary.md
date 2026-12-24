# Automation glossary

The language of one context: organization automation. A word is here only when two or more repositories use it and no schema, data file or page defines it. This file owns these words: another repository that uses one in this sense looks it up here and does not define it again. Unattended pull requests never edit this file. Rename a misleading name before adding a word. If the code disagrees with an entry, the code wins: report it. `Avoid` marks names we rejected.

## Terms

### Capability

One kind of work that automation can do for a repository, such as reviewing a pull request or triaging a work item. What an agent's tools may do is a permission, not a capability.

### Lane

One automation worker with its own job, permissions and recorded outcome, run by a workflow or a local loop. A plain test or lint job is not a lane, and the step that a lane carries out is a **Stage**.

### Leg

One agent session on one credential inside a **Lane** run; when that credential stops working, the next leg takes over. A slice of tests or of a diff is a partition.

Avoid: credential attempt.

### Stage

One configured step of automation work, with its own settings and its own result; a **Capability** has one or more. The stage word that opens a workflow file name is something else: a lifecycle phase.

## Named readers

- `melodic-software/ci-workflows` `.github/actions/collect-review-standards/collect.mjs` (tested by `.github/scripts/collect-review-glossaries.test.cjs`): reads this file from `main` and stages it into `glossary.md` for every CI review run.
- `melodic-software/standards` `REVIEW.md`, [`standards/README.md`](https://github.com/melodic-software/standards/blob/main/standards/README.md#standards-index), and `standards/process/autonomy-boundaries.md`.
- `melodic-software/claude-code-plugins` `docs/glossary.md`, `docs/contracts/loop-lane/README.md`, `docs/conventions/pr-pipeline/README.md`, and `prompts/loops/loop-lane-prompts.md`.
- `melodic-software/claude-code-account-rotation` `GLOSSARY.md`.
