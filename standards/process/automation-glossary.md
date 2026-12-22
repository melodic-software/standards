# Automation glossary

Canonical vocabulary for organization automation across `standards`, `ci-workflows`, infrastructure-as-code, and consuming repositories. Each term names one entity in one to two sentences without embedding business rules, and lists rejected synonyms beside `Avoid:`.

## Lookup

Read this glossary on demand before naming a workflow, lane, label, issue field, script, or documentation section. Never import it into always-loaded session instructions; invoke an explicit lookup step in lane prompts and planning workflows (`Read automation-glossary.md` or `/domain-driven-design:ubiquitous-language lookup`) so terminology stays aligned without crowding always-loaded context.

Unattended pull requests never mutate this file directly. List coined or missing terms under a `Glossary candidates` note in the pull request body for human review, and prune entries only on a concrete trigger (bloat or term collision), never on a blind calendar.

## Terms

### Activity

A named unit of automation work, either a *leaf* (one script or skill with a declared effect and permission grant) or a *composite* (a flat group of leaf children inside one lane).

Avoid: action-unit, job-unit, task-step.

### Agent runner

The managed self-hosted or hosted compute target where agent CLIs execute inference and workspace edits via the `agent-runner` input.

Avoid: llm-host, model-vm, worker-box.

### Autonomy tier

The decision classification (`Tier 1` autonomous-safe, `Tier 2` proposal-only, or `Tier 3` human-intent mandatory) governing whether automation completes a change end-to-end, proposes a draft pull request, or halts for owner input.

Avoid: agent-permission-tier, approval-bucket, yolo-mode.

### Capability

A reusable, single-purpose workflow entrypoint (such as `review-pull-request`, `run-checks`, or `merge-pull-request`) governed by explicit runner, secret, and permission contracts.

Avoid: mega-workflow, monolithic-pipeline, task-macro.

### Capability tier

A coarse model reasoning class (`fast`, `balanced`, or `frontier`) declared in the **Model routing catalog** so callers request reasoning profiles without hardcoding model identifiers.

Avoid: cost-bucket, model-flavor, size-class.

### Command label

An imperative `needs-<noun>` label that dispatches one automation action and is removed unconditionally when the capability run finishes or halts for human input.

Avoid: action-tag, sticky-label, trigger-flag.

### Configuration switch

An external boolean variable (`*_ENABLED` fail-closed or `*_DISABLED` default-on) that only the value `"true"` activates, so leaving it unset preserves the safe default.

Avoid: feature-bit, numeric-flag, presence-toggle.

### Control plane

The deterministic GitHub Actions workflows, trigger gates, admission controllers, and **Token broker** governance coordinating automation runs without hosting agent inference.

Avoid: central-brain, control-hub, master-pipeline.

### Control runner

The lightweight compute target running deterministic setup, trigger verification, and post-processing jobs via the `control-runner` input without agent inference credentials.

Avoid: driver-node, gate-vm, setup-host.

### Event label

A stateful outcome or gate label (such as `needs-human` or `needs-rebase`) applied to record issue or pull-request status rather than dispatching a command.

Avoid: command-tag, status-trigger, work-queue-label.

### Fleet daemon

The long-lived managed runner service polling repository automation queues and maintaining warmed local toolchains and provider runtimes.

Avoid: cron-agent, host-poller, runner-daemon.

### Harness problem

A structured record of a tooling, environment, permission, or runtime defect (`harnessProblems` in the agent execution result record) emitted by an unattended agent run without overloading product-intent holds.

Avoid: env-note, harness-complaint, tool-warning.

### Lane

A named top-level CI job or autonomous workflow role (such as `code-review`, `Test Bash`, `intake`, or `unblock`) with a stable identifier, declared permission boundary, and structured outcome record.

Avoid: agent-job, bot-pipeline, worker-flow.

### Leg

One isolated credential or execution fallback attempt (`primary`, `fallback`, `api-key`, or `subscription`) inside a **Lane** run that hands off to the next leg on a capacity stop, never used for test partitions.

Avoid: auth-retry, credential-attempt, fallback-run, test-leg.

### Model routing catalog

The versioned JSON registry mapping work type, **Capability tier**, and workload to ordered provider candidates, circuit-breaker switches, and self-hosted endpoint bindings.

Avoid: hardcoded-model-list, prompt-model-map, static-model-table.

### Orchestrator

A reusable coordination workflow or scheduler dispatching **Capabilities**, **Partitions**, and verdict aggregation across independent automation runs.

Avoid: god-workflow, master-job, monolith-pipeline.

### Partition

A semantically named, non-overlapping slice of work (lowercase kebab-case slug or diff slice) distributed across parallel **Capability** or matrix **Lane** runs.

Avoid: chunk-leg, matrix-shard, split-slot.

### Reconciler

The control-plane recovery mechanism that detects dropped, stalled, or budget-deferred workflow runs and re-triggers them so live state converges without manual intervention.

Avoid: healer, retry-cron, watchdog.

### Shard

A mechanical `I/N` index slice (such as `--shard 1/4` in manual sweeps), never used as a CI matrix key for domain-grouped test **Lanes**.

Avoid: domain-shard, semantic-shard, test-bucket.

### Stage

A workflow lifecycle phase (`intake`, `plan`, `work`, `pr`, `post-merge`, `release`, `maintenance`, `upstream`) or composable execution phase inside a multi-phase **Lane** pipeline that emits a SHA-bound verdict.

Avoid: check-phase, pipeline-step, review-pass.

### Suite

An individual executable test file or test package mapped from changed paths by an affected-test planner and scheduled inside a **Partition**.

Avoid: test-bucket, test-leg, test-shard.

### Token broker

The OIDC token-exchange service that validates GitHub Actions OIDC claims and mints single-repository, effect-scoped installation tokens without exposing App private keys to runners.

Avoid: credential-bot, mint-proxy, token-service.

### Trust root

The branch-protected configuration and floor paths (`HOLD_PATH_FLOOR`, broker-read policy files on `main`, and owner-merge rules) that autonomous lanes cannot modify without human approval.

Avoid: admin-paths, protected-files, root-config.

### Unblock

An automated pull-request remediation lane (`pr-unblock-*` or the `unblock` capability family) that resolves a concrete merge blocker (merge conflicts, review feedback, failing checks, or dependency drift) on an open pull request.

Avoid: auto-repair, fixer, patcher.

### Verifier

The post-implementation check (`pr-verify` or `spec-verify`) that evaluates whether a pull request's diff fulfills its linked work item's acceptance criteria and publishes a SHA-bound verdict.

Avoid: diff-checker, intent-linter, qa-bot.

### Work-item

The provider-agnostic abstraction for a tracked unit of work (GitHub Issue, Work Item, or external tracker entry) processed by triage, planning, and implementation capabilities.

Avoid: jira-ticket, raw-issue-card, tracker-row.

## Relationships

- The **Control plane** validates triggers via **Event labels**, **Command labels**, and **Configuration switches**, authenticates OIDC identity through the **Token broker**, dispatches setup to a **Control runner**, and routes inference jobs to an **Agent runner** hosted by the **Fleet daemon**.
- Each **Capability** executes under an **Autonomy tier** and selects provider models from the **Model routing catalog** by **Capability tier**, while **Orchestrators** fan out parallel **Partitions** across runs.
- Each **Lane** orders **Stages**, binds **Activities**, and runs isolated credential **Legs** under declared trust boundaries, recording tooling or environment faults as **Harness problems** in telemetry distinct from `needs-human` product holds.
- Before a write **Activity** mutates repository state, it exchanges a GitHub Actions OIDC token with the **Token broker**, which validates callers against the repository's **Trust root** on `main`.
- After a pull request opens, the **Verifier** checks the diff against acceptance criteria, **Unblock** lanes resolve merge blockers, and the **Reconciler** recovers dropped or budget-deferred runs.
- For normative organization target versions across toolchains and consumed linters, see [`runtime-matrix.md`](https://github.com/melodic-software/standards/blob/main/standards/engineering/runtime-matrix.md).

## Normative control-plane primitives

Canonical deterministic helper operations keep sensitive classification and sanitization outside prompt-driven steps:

- `classify-bot-threads`: deterministically classifies automated review-bot pull request threads into actionable blockers versus resolved or informational notes before remediation runs.
- `classify-survivors`: deterministically classifies surviving mutation-testing mutants into real behavioral gaps versus equivalent mutants before filing follow-up work.
- `drop-security-disclosures`: deterministically strips sensitive security findings and stack disclosures before forwarding payloads to lower-trust outputs or cross-repo artifacts.

## Flagged ambiguities

- **`provenance:` vs. `source:` labels:** Both describe where an issue originated across repository label sets. Converge on one origin prefix in [`label-taxonomy.md`](https://github.com/melodic-software/standards/blob/main/standards/process/label-taxonomy.md) instead of keeping both active.
- **`Acceptance criteria` vs. `Done when`:** Issue forms use `Acceptance criteria` and decomposed vertical slices use `Done when` ([`filing-prs-and-issues.md`](https://github.com/melodic-software/standards/blob/main/standards/process/filing-prs-and-issues.md)). Both name the verifiable pass/fail checks the **Verifier** evaluates; do not invent a third heading.
- **`Work status` vs. `Issue Status` vs. `status:` vs. `CI Status`:** `Work status` is the organization custom issue field that drives automation routing, `Issue Status` is GitHub's native lifecycle status (`Backlog` through `Done`), separate from Open/Closed ([`issue-tracker.md`](https://github.com/melodic-software/standards/blob/main/standards/process/issue-tracker.md)), `status:` labels are retired ([ADR 0019](https://github.com/melodic-software/github-iac/blob/main/docs/adr/0019-native-github-metadata-and-label-grammar.md)), and `CI Status` is the single required pull-request status check context.
