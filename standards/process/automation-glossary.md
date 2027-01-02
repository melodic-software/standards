# Automation glossary

The language of one context: organization automation. A word is here only when two or more repositories use it and no schema, data file or page defines it. This file owns these words: another repository that uses one in this sense looks it up here and does not define it again. Unattended pull requests never edit this file. Rename a misleading name before adding a word. If the code disagrees with an entry, the code wins: report it. `Avoid` marks names we rejected.

## Terms

### Activity

One unit of work in a process, such as **Research** or **Diagnosis**. A step is something else: a part of a job in GitHub Actions.

### Ad hoc run

One run of a **Cloud agent** on a task that is chosen when the run is started. Other **Lanes** do a job that is fixed in advance.

Avoid: on-demand run.

### Admission control

A stateless pre-dispatch policy check that decides whether a target repository, mode, and compute tier permit starting a run. Permanent policy denials are distinct from transient capacity refusals.

Avoid: placement gate.

### Agent client

The interface between a person and their agent sessions. What a person sends through it is a user message and can grant approval.

### Automation

The organization's system that does repository work without a person driving each step: its **Lanes**, workflows and local loops. `Avoid` covers this sense only; the Factory design pattern keeps its name.

Avoid: factory, software factory.

### Backpressure

A transient capacity or rate-limit signal instructing callers to pause until a returned deadline or active run finishes instead of retrying immediately or spilling work elsewhere.

### Bulkhead

An isolation boundary that caps the resources or work in progress one workload or **Lane** may consume so saturation cannot cascade to other work. Applies to per-lane CI limits and OS-level host limits alike.

### Capability

One kind of work that automation can do for a repository, such as reviewing a pull request or triaging a work item. What an agent's tools may do is a permission, not a capability.

### Checkpoint

A saved mid-run patch and state record on a work branch and issue comment that lets a later **Leg** or different **Harness** resume unfinished work without starting over.

### Cloud agent

A coding agent that runs on remote infrastructure instead of a person's computer. Here most run in GitHub Actions.

### Codebase exploration

Reading our own code, configuration and history to learn how something works and why it is so.

### CONWIP

Constant Work In Progress: a pull-based ceiling on open automated pull requests per **Lane** so excess work waits before creation rather than saturating human review bandwidth.

Avoid: high water.

### Cross-session message

A message that one agent session sends to another. It never grants approval.

### Diagnosis

Showing by experiment why something fails. The fix is not part of it.

Avoid: debugging, troubleshooting, root cause analysis.

### Discovery

Finding out which problem is worth solving. It uses elicitation and **Investigation**, and ends with going on or stopping.

### Effect

A named read or write scope that a **Capability** may request from the token broker, such as `read-only` or `branch-push`. The broker translates an effect into a least-privilege GitHub token grant; what an agent's tools may do inside its sandbox is a permission, not an effect.

### Harness

The agent CLI runtime and sandbox adapter that runs a **Stage**, such as `claude-code` or `codex`. Distinct from a **Provider**, which authenticates or bills the model backend, and from a model identifier.

### Implementation

Making an agreed change. A build is something else: compiling and packaging.

### Investigation

Answering open questions with evidence, without changing the product. Its **Activities** are **Codebase exploration**, **Research**, **Proof of concept**, reproduction and **Diagnosis**.

### Lane

One automation worker with its own job, permissions and recorded outcome, run by a workflow or a local loop. A plain test or lint job is not a lane, and the step that a lane carries out is a **Stage**.

### Leg

One agent session on one credential inside a **Lane** run; when that credential stops working, the next leg takes over. A slice of tests or of a diff is a partition.

Avoid: credential attempt.

### Model level

How much intelligence a task gets for its time and money: `fast`, `balanced`, `strong` or `frontier`, from least to most. Each level stands for a model, so a new model release changes one setting.

Avoid: capability tier.

### Orchestration

How one task is split over one or more agents: a single agent, subagents or a workflow of many agents. Where agents run, and what may start without asking, is a separate question: [cloud-orchestration.md](https://github.com/melodic-software/standards/blob/main/standards/process/cloud-orchestration.md).

### Proof of concept

Throwaway code that shows whether an approach would work. It ends with a verdict.

Avoid: spike.

### Provider

The model vendor or authentication backend behind one or more **Harnesses**, such as `anthropic` or `openai`. Credentials, kill switches and quota limits belong to a provider; CLI flags, stream formats and sandboxes belong to a harness. Secret sources and issue trackers are outside this sense.

### Rate-limit backoff window

A shared, deadline-bounded wait period recorded from GitHub rate-limit response headers during which processes fail fast without sending further requests to the limited scope.

Avoid: cooldown latch.

### Research

Reading primary sources outside our own system. Reading our own code is **Codebase exploration**.

### Stage

One configured step of automation work, with its own settings and its own result; a **Capability** has one or more. The stage word that opens a workflow file name is something else: a lifecycle phase.

### Unattended

Running without a person present. Someone may read the result later.

Avoid: AFK.

### Workspace overlap

Advisory detection of concurrent local or remote checkouts, claimed issues, recent branches, and open pull request path collisions targeting the same repository.

Avoid: overlapping work.

### Write pacer

A cross-process guard that spaces mutating GitHub API requests at least one second apart to respect secondary rate limits.

## Named readers

- `melodic-software/ci-workflows` `.github/actions/collect-review-standards/collect.mjs` (tested by `.github/scripts/collect-review-glossaries.test.cjs`): reads this file from `main` and stages it into `glossary.md` for every CI review run.
- `melodic-software/standards` `REVIEW.md`, [`standards/README.md`](https://github.com/melodic-software/standards/blob/main/standards/README.md#standards-index), and `standards/process/autonomy-boundaries.md`.
- `melodic-software/claude-code-account-rotation` `GLOSSARY.md`.
