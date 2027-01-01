# Cloud-first local orchestration

What may run in the cloud, what stays on the computer, and what may start without asking. [agent-safety.md](https://github.com/melodic-software/standards/blob/main/standards/process/agent-safety.md) and [autonomy-boundaries.md](https://github.com/melodic-software/standards/blob/main/standards/process/autonomy-boundaries.md) apply to every run. How to start a run, wait for it and read its result is in the documentation of each tool.

## Automate first, keep runs fast

- **Automation first:** a repeatable software-lifecycle step (triage, review, verification, release, upkeep) runs as a GitHub Actions workflow, built per [github-actions-workflows.md](https://github.com/melodic-software/standards/blob/main/standards/engineering/github-actions-workflows.md), before a person or a local session repeats it by hand. A local session orchestrates and decides; it does not redo what a workflow can do.
- **Run latency:** keep each run as short as its task allows: give it the narrowest scope and context, start it from an event rather than a poll, and treat a run that has grown slower as something to fix (narrow, cache or split it), not to wait out. Git hook budgets stay with [check-placement.md](https://github.com/melodic-software/standards/blob/main/standards/engineering/check-placement.md#the-rules).

## Local vs cloud boundary

Where the full test suite of a change runs is [one separate rule](https://github.com/melodic-software/standards/blob/main/standards/process/filing-prs-and-issues.md#pull-request-lifecycle). For other work, the default is the cloud. Work runs locally only when it needs local resources or live interaction with the owner, or when [a rule on what may start](https://github.com/melodic-software/standards/blob/main/standards/process/cloud-orchestration.md#what-may-start-without-asking) keeps it local.

- **Keep local:** interactive human alignment and interviews, visual taste and rapid UI prototyping, and GPU- or host-bound hardware tasks.
- **Offload to cloud, read-only:** broad codebase exploration, cross-repository code reads, and reviews or scans that need no shell. A run may also execute tests or try a proof of concept in throwaway code when it only reports and changes nothing in the repository.
- **Offload to cloud, web research:** put the question into an issue and add `needs-research`. The research agent has the open web and posts its report on the issue. The label starts nothing where `WORKFLOWS_DISABLED` is `true` or `automation.json` turns the research stage off. In a private repository the agent sees no code, and only issues and comments that people wrote and edited. Its searches can reveal what the issue says, so leave out secrets and private details that the question does not need.
- **Offload to cloud, draft pull request:** scoped changes with acceptance criteria that the run can check itself. Derive missing acceptance criteria from recorded intent; escalate only missing or contradictory intent ([owner stop contract](https://github.com/melodic-software/standards/blob/main/standards/review/policy-defaults.md#owner-stop-contract)).

## Local harness diversification

When work stays local (because it belongs on the local side of the boundary above or cloud dispatch hits a permanent policy refusal or unavailable tool), delegate across installed external agent harnesses to diversify provider usage and preserve the driving session's quota while keeping wall-clock latency bounded. Take the order, models and effort from the user's `delegation-preferences.json` ([location](https://github.com/melodic-software/standards/blob/main/standards/process/agent-prompt-overrides.md#operational-invariants)).

Skip whichever harness is already driving the active session, and fan out independent repository or file slices in parallel rather than serially so diversification does not inflate turnaround time.

## What may start without asking

- **Without asking:** a run that only reads, reports or opens a draft pull request, including research started with its label. This holds for every harness, on public and private repositories, within the limits below.
- **Ask a person first:** a run that can merge, release, deploy, delete, add cost or do anything else that is hard to undo, or whose effect is unclear. Use a harness that can show the approval.
- **Cloud pull request limit:** the workflow refuses a draft pull request run while too many pull requests from cloud runs of the same capability are open. Pull requests of people and local agents do not count.
- **Private repositories:** work stays local unless the readiness check of the tool reports that compute included in the plan is left.
- **Public repositories:** never put private text into a run. Its instructions and results are public, and no tool checks the text for you.
- **A refused start:** when a limit is reached, wait until it is free and try again. When a policy refuses the run or a tool is missing, work locally and report the reason word for word. Never widen an allowlist or start the run another way.

## Named readers

- `melodic-software/standards` [`standards/README.md`](https://github.com/melodic-software/standards/blob/main/standards/README.md#standards-index) and [`standards/process/agent-prompt-overrides.md`](https://github.com/melodic-software/standards/blob/main/standards/process/agent-prompt-overrides.md): send sessions here.
- Local human-in-the-loop agent sessions orchestrating cloud runs across `melodic-software` repositories.
