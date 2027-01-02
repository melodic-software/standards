# Cloud-first local orchestration

What may run in the cloud, what stays on the computer, and what may start without asking. [agent-safety.md](https://github.com/melodic-software/standards/blob/main/standards/process/agent-safety.md) and [autonomy-boundaries.md](https://github.com/melodic-software/standards/blob/main/standards/process/autonomy-boundaries.md) apply to every run. How to start a run, wait for it and read its result is in the documentation of each tool.

## Automate first, keep runs fast

- **Automation first:** a repeatable software-lifecycle step (triage, review, verification, release, upkeep) runs as a GitHub Actions workflow, built per [github-actions-workflows.md](https://github.com/melodic-software/standards/blob/main/standards/engineering/github-actions-workflows.md), before a person or a local session repeats it by hand. A local session orchestrates and decides; it does not redo what a workflow can do.
- **Run latency:** keep each run as short as its task allows: give it the narrowest scope and context, start it from an event rather than a poll, and treat a run that has grown slower as something to fix (narrow, cache or split it), not to wait out. Git hook budgets stay with [check-placement.md](https://github.com/melodic-software/standards/blob/main/standards/engineering/check-placement.md#the-rules).

## Local vs cloud boundary

Where the full test suite of a change runs is [one separate rule](https://github.com/melodic-software/standards/blob/main/standards/process/filing-prs-and-issues.md#pull-request-lifecycle). For other work, the default is the cloud. Work runs locally only when it needs local resources or live interaction with the owner, or when [a rule on what may start](https://github.com/melodic-software/standards/blob/main/standards/process/cloud-orchestration.md#what-may-start-without-asking) keeps it local.

- **Keep local:** interactive human alignment and interviews, visual taste and rapid UI prototyping, and GPU- or host-bound hardware tasks. Bound local CPU, memory, I/O, and process count with OS-level host bulkheads (`cgroup v2` user slices on Linux/WSL, Job Objects on Windows) and static toolchain caps rather than an advisory local concurrency queue; each heavy local workload runs inside its own host bulkhead.
- **Offload to cloud, read-only (`readonly`):** broad codebase exploration, cross-repository code reads, and reviews or scans that need no shell.
- **Offload to cloud, sandboxed verification (`verify`):** tests or a throwaway proof of concept that need a sandboxed shell, report results, and change nothing in the repository.
- **Offload to cloud, web research:** put the question into an issue and add `needs-research`. The research agent has the open web and posts its report on the issue. The label starts nothing where `WORKFLOWS_DISABLED` is `true` or `automation.json` turns the research stage off. In a private repository the agent sees no code, and only issues and comments that people wrote and edited. Its searches can reveal what the issue says, so leave out secrets and private details that the question does not need.
- **Offload to cloud, draft pull request (`draft-pr`):** scoped changes with acceptance criteria that the run can check itself. Derive missing acceptance criteria from recorded intent; escalate only missing or contradictory intent ([owner stop contract](https://github.com/melodic-software/standards/blob/main/standards/review/policy-defaults.md#owner-stop-contract)).

## Local harness diversification

When work stays local (because it belongs on the local side of the boundary above, or cloud dispatch returns `PolicyDenied` or an unavailable tool), delegate across installed external agent harnesses to diversify provider usage and preserve the driving session's quota while keeping wall-clock latency bounded. Take the order, `modelLevel` and effort from the user's `delegation-preferences.json` (local harness routing only; [location](https://github.com/melodic-software/standards/blob/main/standards/process/agent-prompt-overrides.md#operational-invariants)).

Skip whichever harness is already driving the active session, and fan out independent repository or file slices in parallel rather than serially so diversification does not inflate turnaround time.

## What may start without asking

- **Without asking:** a run in `readonly`, `verify`, or `draft-pr` mode, including research started with its label. This holds for every harness, on public and private repositories, subject to stateless admission control and the limits below.
- **Ask a person first:** a run that can merge, release, deploy, delete, add cost or do anything else that is hard to undo, or whose effect is unclear. Use a harness that can show the approval.
- **Per-lane CONWIP bulkheads:** GitHub Actions enforces concurrency and WIP at the platform boundary. Each automated lane maintains its own strict CONWIP bulkhead (`wipLimit` open pull requests for that lane's branch prefix: `automation/issue-*` for work implementation, `automation/ad-hoc-*` for ad hoc runs). Pull requests of people, local agents, and other lanes do not count against a lane's limit.
- **Private repositories:** admission control permits cloud runs on a private repository only when both `workflowsEnabled` (`WORKFLOWS_DISABLED` is not `'true'`) and `includedComputeAvailable` (`CI_BUDGET_ACTIVE_TIER == 'tier-0-ghec'`) hold, failing closed before metered spillover. When either check fails or is unreadable, work stays local.
- **Public repositories:** never put private text into a run. Its instructions and results are public, and no tool checks the text for you. (`workflowsEnabled` still gates public repositories.)
- **Refused starts (`CapacityRefused` vs `PolicyDenied`):**
  - On `CapacityRefused` (transient rate-limit backpressure or a saturated lane ceiling), honor backpressure: await the returned `retryAt` deadline or run IDs event-driven before retrying.
  - On `PolicyDenied` (permanent policy refusal such as `WORKFLOWS_DISABLED`, `INCLUDED_COMPUTE_EXHAUSTED`, or a disallowed target or mode) or a missing tool, work locally where independently authorized and report the reason word for word. Never widen an allowlist or start the run another way.

## Named readers

- `melodic-software/standards` [`standards/README.md`](https://github.com/melodic-software/standards/blob/main/standards/README.md#standards-index) and [`standards/process/agent-prompt-overrides.md`](https://github.com/melodic-software/standards/blob/main/standards/process/agent-prompt-overrides.md): send sessions here.
- Local human-in-the-loop agent sessions orchestrating cloud runs across `melodic-software` repositories.
