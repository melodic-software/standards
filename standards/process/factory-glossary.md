# Shared factory glossary

Canonical vocabulary for the organization's autonomous software factory across `standards`, `ci-workflows`, `azure-iac`, `github-iac`, and consuming repositories. Each term names one entity in one to two sentences without embedding business rules, and lists rejected synonyms beside `Avoid:`.

## Lookup

Read this glossary on demand before naming a workflow, lane, label, issue field, script, or documentation section. Never import it into always-loaded session instructions; invoke an explicit lookup step in lane prompts and planning workflows (`Read factory-glossary.md` or `/domain-driven-design:ubiquitous-language lookup`) so terminology stays aligned without crowding always-loaded context.

Unattended pull requests never mutate this file directly. List coined or missing terms under a `Glossary candidates` note in the pull request body for human review, and prune entries only on a concrete trigger (bloat or term collision), never on a blind calendar.

## Terms

### Activity

A named unit of factory work, either a *leaf* (one script or skill with a declared effect and permission grant) or a *composite* (a flat group of leaf children inside one lane).

Avoid: action-unit, job-unit, task-step.

### Conveyor

The pull-based work-in-progress flow that admits triaged issues into active work while bounded by a WIP cap (`CONWIP` low-water and high-water thresholds).

Avoid: backlog-drain, blind-poller, queue-cron.

### Lane

A named autonomous workflow or pipeline role (such as `code-review`, `intake`, `work`, or `unblock`) with a stable identifier, declared permission boundary, and structured lane-outcome record.

Avoid: agent-job, bot-pipeline, worker-flow.

### Leg

One isolated credential attempt (`api-key`, `subscription`, or `fallback`) inside a **Lane** run that executes the agent CLI under a single secret and hands off to the next leg on a capacity stop.

Avoid: auth-retry, credential-attempt, fallback-run.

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

The post-implementation check (`pr-verify` or `spec-verify`) that evaluates whether a pull request's diff fulfills its linked issue's acceptance criteria and publishes a SHA-bound verdict.

Avoid: diff-checker, intent-linter, qa-bot.

## Relationships

- A **Conveyor** admits triaged issues into active **Lanes** while total in-flight work stays under its WIP cap.
- Each **Lane** orders one or more **Stages** or **Slots**, each **Slot** binds one **Activity** (leaf or composite of leaves), and each agent invocation runs through one or more credential **Legs** (`api-key`, `subscription`, `fallback`).
- Before a write **Activity** mutates repository state, it exchanges a GitHub Actions OIDC token with the **Token broker**, which validates the caller against the repository's **Trust root** on `main`.
- After a pull request opens, the **Verifier** checks the diff against issue acceptance criteria, **Unblock** lanes resolve merge blockers, and the **Reconciler** recovers dropped or budget-deferred runs.
- After pull requests merge, a scheduled **Sweep** simplifies cross-PR duplication in batches and replenishes the ready queue without re-triggering open pull requests.

## Flagged ambiguities

- **`provenance:` vs. `source:` labels:** Both describe where an issue originated across repository label sets. Converge on one origin prefix in [label-taxonomy.md](https://github.com/melodic-software/standards/blob/main/standards/process/label-taxonomy.md) instead of keeping both active.
- **`Acceptance criteria` vs. `Done when`:** Issue forms use `Acceptance criteria` and decomposed vertical slices use `Done when` ([filing-prs-and-issues.md](https://github.com/melodic-software/standards/blob/main/standards/process/filing-prs-and-issues.md)). Both name the verifiable pass/fail checks the **Verifier** evaluates; do not invent a third heading.
- **`Work status` vs. `Issue Status` vs. `status:` vs. `CI Status`:** `Work status` is the organization custom issue field that drives factory routing, `Issue Status` is GitHub's native Open/Closed state, `status:` labels are legacy fallbacks scheduled for retirement ([issue-tracker.md](https://github.com/melodic-software/standards/blob/main/standards/process/issue-tracker.md)), and `CI Status` is the single required pull-request status check context.
