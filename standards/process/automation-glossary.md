# Automation glossary

The language of one context: organization automation. A word is here only when two or more repositories use it and no schema, data file or page defines it. This file owns these words: another repository that uses one in this sense looks it up here and does not define it again. Unattended pull requests never edit this file. Rename a misleading name before adding a word. If the code disagrees with an entry, the code wins: report it. `Avoid` marks names we rejected.

## Terms

### Automation

The organization's system that does repository work without a person driving each step: its **Lanes**, workflows and local loops. `Avoid` covers this sense only; the Factory design pattern and identifiers such as `factory-handoff:v1` keep their names.

Avoid: factory, software factory.

### Capability

One kind of work that automation can do for a repository, such as reviewing a pull request or triaging a work item. What an agent's tools may do is a permission, not a capability.

### Checkpoint

A saved mid-run patch and state record on a work branch and issue comment that lets a later **Leg** or different **Harness** resume unfinished work without starting over. Distinct from the `factory-handoff:v1` envelope that transfers work between a local session and a remote **Lane**.

### Effect

A named read or write scope that a **Capability** may request from the token broker, such as `read-only` or `branch-push` (the `allowedEffects` enum owns the full list). The broker translates an effect into a least-privilege GitHub token grant; what an agent's tools may do inside its sandbox is a permission, not an effect.

### Harness

The agent CLI runtime and sandbox adapter that runs a **Stage**, such as `claude-code` or `codex`. Distinct from a **Provider**, which authenticates or bills the model backend, and from a model identifier.

### Lane

One automation worker with its own job, permissions and recorded outcome, run by a workflow or a local loop. A plain test or lint job is not a lane, and the step that a lane carries out is a **Stage**.

### Leg

One agent session on one credential inside a **Lane** run; when that credential stops working, the next leg takes over. A slice of tests or of a diff is a partition.

Avoid: credential attempt.

### Provider

The model vendor or authentication backend behind one or more **Harnesses**, such as `anthropic` or `openai`. Credentials, kill switches and quota limits belong to a provider; CLI flags, stream formats and sandboxes belong to a harness. The `provider` keys under `secrets` and `workTracking` in `automation.json` name a secret source and an issue tracker, not this.

### Stage

One configured step of automation work, with its own settings and its own result; a **Capability** has one or more. The stage word that opens a workflow file name is something else: a lifecycle phase.

## Named readers

- `melodic-software/ci-workflows` `.github/actions/collect-review-standards/collect.mjs` (tested by `.github/scripts/collect-review-glossaries.test.cjs`): reads this file from `main` and stages it into `glossary.md` for every CI review run.
- `melodic-software/standards` `REVIEW.md`, [`standards/README.md`](https://github.com/melodic-software/standards/blob/main/standards/README.md#standards-index), and `standards/process/autonomy-boundaries.md`.
- `melodic-software/claude-code-plugins` `GLOSSARY.md`, `lib/references/loop-lane/README.md`, `lib/references/pr-pipeline.md`, and `prompts/loops/loop-lane-prompts.md`.
- `melodic-software/claude-code-account-rotation` `GLOSSARY.md`.
