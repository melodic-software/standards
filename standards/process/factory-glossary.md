# Shared factory glossary

Canonical vocabulary for the organization's autonomous software factory across `standards`, `ci-workflows`, `azure-iac`, `github-iac`, and consuming repositories. Each term names one entity in one to two sentences without embedding business rules, and lists rejected synonyms beside `Avoid:`.

## Lookup

Read this glossary on demand before naming a workflow, lane, label, issue field, script, or documentation section. Never import it into always-loaded session instructions; invoke an explicit lookup step in lane prompts and planning workflows (`Read factory-glossary.md` or `/domain-driven-design:ubiquitous-language lookup`) so terminology stays aligned without crowding always-loaded context.

Unattended pull requests never mutate this file directly. List coined or missing terms under a `Glossary candidates` note in the pull request body for human review, and prune entries only on a concrete trigger (bloat or term collision), never on a blind calendar.

## Terms

### Activity

A named unit of factory work, either a *leaf* (one script or skill with a declared effect and permission grant) or a *composite* (a flat group of leaf children inside one lane).

Avoid: action-unit, job-unit, task-step.

### Agent runner

The managed self-hosted or hosted compute target where agent CLIs execute inference and workspace edits via the `agent-runner` input.

Avoid: llm-host, model-vm, worker-box.

### Control plane

The deterministic GitHub Actions workflows, trigger gates, admission controllers, and **Token broker** governance coordinating automation runs without hosting agent inference.

Avoid: central-brain, control-hub, master-pipeline.

### Control runner

The lightweight compute target running deterministic setup, trigger verification, and post-processing jobs via the `control-runner` input without agent inference credentials.

Avoid: driver-node, gate-vm, setup-host.

### Conveyor

The pull-based work-in-progress flow that admits triaged **Work-items** into active work while bounded by a WIP cap (`CONWIP` low-water and high-water thresholds).

Avoid: backlog-drain, blind-poller, queue-cron.

### Fleet daemon

The long-lived managed runner service polling repository automation queues and maintaining warmed local toolchains and provider runtimes.

Avoid: cron-agent, host-poller, runner-daemon.

### Lane

A named autonomous workflow or pipeline role (such as `code-review`, `intake`, `work`, or `unblock`) with a stable identifier, declared permission boundary, and structured lane-outcome record.

Avoid: agent-job, bot-pipeline, worker-flow.

### Leg

One isolated credential attempt (`api-key`, `subscription`, or `fallback`) inside a **Lane** run that executes the agent CLI under a single secret and hands off to the next leg on a capacity stop.

Avoid: auth-retry, credential-attempt, fallback-run.

### Orchestrator

A reusable coordination workflow or scheduler dispatching capability calls, **Partitions**, and verdict aggregation across independent automation runs.

Avoid: god-workflow, master-job, monolith-pipeline.

### Partition

An independent slice of work—replacing legacy `Shard`—distributed across parallel capability runs via numeric partition index and count bounds.

Avoid: chunk-leg, shard, split-slot.

### Reconciler

The control-plane recovery mechanism that detects dropped, stalled, or budget-deferred workflow runs and re-triggers them so live state converges without manual intervention, distinct from scheduled **Sweep** passes.

Avoid: healer, retry-cron, watchdog.

### Slot

A scheduled position inside a lane that binds one activity with its `enabled` flag, ordering dependencies, and applicability predicate.

Avoid: job-slot, step-slot, task-slot.

### Stage

A composable execution phase inside a multi-phase **Lane** pipeline (such as `code-review`, `security-review`, `merge-risk`, `spec-verify`, or `bugbot-triage`) that runs in parallel or sequence and emits a SHA-bound verdict.

Avoid: check-phase, pipeline-step, review-pass.

### Sweep

A periodic post-merge factory pass (`factory-sweep`) that simplifies recent cross-PR duplication (`simplify`) or replenishes the ready queue when work drops below the **Conveyor** low-water mark (`replenish`) without invalidating open pull-request commit SHAs.

Avoid: upkeep, cleanup-pr, polish-lane, refactor-bot.

### Token broker

The Azure Function service (`func-melo-broker-prod`) that validates GitHub Actions OIDC claims (including `repo_property_lanes_broker`) and mints single-repository, effect-scoped installation tokens without exposing the App private key to runners.

Avoid: credential-bot, mint-proxy, token-service.

### Trust root

The branch-protected configuration and floor paths (`HOLD_PATH_FLOOR`, broker-read policy files on `main`, and owner-merge rules) that autonomous lanes cannot modify without human approval.

Avoid: admin-paths, protected-files, root-config.

### Unblock

An automated pull-request remediation lane (`pr-unblock-*` or the `unblock` stage) that resolves a concrete merge blocker (merge conflicts, review feedback, failing checks, or dependency drift) on an open pull request.

Avoid: auto-repair, fixer, patcher.

### Verifier

The post-implementation check (`pr-verify` or `spec-verify`) that evaluates whether a pull request's diff fulfills its linked work item's acceptance criteria and publishes a SHA-bound verdict.

Avoid: diff-checker, intent-linter, qa-bot.

### Work-item

The provider-agnostic abstraction for a tracked unit of work (GitHub Issue, Work Item, or external tracker entry) processed by triage, planning, and implementation capabilities.

Avoid: jira-ticket, raw-issue-card, tracker-row.

## Relationships

- The **Control plane** validates triggers and OIDC identity through the **Token broker**, dispatches lightweight jobs to a **Control runner**, and routes inference jobs to an **Agent runner** hosted by the **Fleet daemon**.
- A **Conveyor** admits triaged **Work-items** into active **Lanes** while **Orchestrators** fan out parallel **Partitions** across capability runs.
- Each **Lane** orders **Stages** or **Slots**, each **Slot** binds one **Activity**, and credential **Legs** execute under declared trust boundaries.
- Before a write **Activity** mutates repository state, it exchanges a GitHub Actions OIDC token with the **Token broker**, which validates callers against the repository's **Trust root** on `main`.
- After a pull request opens, the **Verifier** checks the diff against acceptance criteria, **Unblock** lanes resolve merge blockers, and the **Reconciler** recovers dropped or budget-deferred runs.
- After pull requests merge, a scheduled **Sweep** simplifies cross-PR duplication in batches and replenishes the ready queue without re-triggering open pull requests.

## Normative control-plane primitives

Canonical deterministic helper operations keep sensitive classification and sanitization outside prompt-driven steps:

- `classify-bot-threads`: deterministically classifies automated review-bot pull request threads into actionable blockers versus resolved or informational notes before remediation runs.
- `classify-survivors`: deterministically classifies surviving mutation-testing mutants into real behavioral gaps versus equivalent mutants before filing follow-up work.
- `drop-security-disclosures`: deterministically strips sensitive security findings and stack disclosures before forwarding payloads to lower-trust outputs or cross-repo artifacts.

## Normative org language and runtime matrix

All organization automation tools, workflows, and consumed binaries target this canonical language and runtime matrix:

| Surface | Normative language / runtime | Notes |
| --- | --- | --- |
| Scripts, CLIs, and Actions automation | TypeScript 7.0.2 / Node 24 | Default runtime for Actions composite helpers, schemas, and policy tooling |
| Cloud services and high-throughput CLI tools | Go | Used where single static binaries or concurrent control-plane daemons fit best |
| .NET services and IaC tooling | C# / .NET 11.0.1 GA (+ .NET 10 LTS where platform-pinned) | Use .NET 11.0.1 GA by default; pin .NET 10 LTS where external Azure/hosting platforms require an LTS target |
| Linting and static analysis tools | Consumed Rust / Go binaries | Consume prebuilt native linters (`biome`, `ruff`, `ast-grep`, `actionlint`, `zizmor`, `typos`, `gitleaks`) rather than reimplementing engines |

## Flagged ambiguities

- **`provenance:` vs. `source:` labels:** Both describe where an issue originated across repository label sets. Converge on one origin prefix in [label-taxonomy.md](https://github.com/melodic-software/standards/blob/main/standards/process/label-taxonomy.md) instead of keeping both active.
- **`Acceptance criteria` vs. `Done when`:** Issue forms use `Acceptance criteria` and decomposed vertical slices use `Done when` ([filing-prs-and-issues.md](https://github.com/melodic-software/standards/blob/main/standards/process/filing-prs-and-issues.md)). Both name the verifiable pass/fail checks the **Verifier** evaluates; do not invent a third heading.
- **`Work status` vs. `Issue Status` vs. `status:` vs. `CI Status`:** `Work status` is the organization custom issue field that drives factory routing, `Issue Status` is GitHub's native Open/Closed state, `status:` labels are legacy fallbacks scheduled for retirement ([issue-tracker.md](https://github.com/melodic-software/standards/blob/main/standards/process/issue-tracker.md)), and `CI Status` is the single required pull-request status check context.
