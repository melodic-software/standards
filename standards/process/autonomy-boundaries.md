# Autonomy boundaries

Three-tier decision and execution matrix separating autonomous automation work from proposal-only changes and human-intent gates. Every automation [capability](https://github.com/melodic-software/standards/blob/main/standards/process/automation-glossary.md#capability) reads this boundary before taking write actions. All links are absolute because consuming repositories read this document from `main`.

## Three-tier autonomy matrix

| Tier | Classification | Permitted actions | Termination and escalation rule |
| --- | --- | --- | --- |
| Tier 1 | Autonomous-safe | Deterministic checks (`run-checks`), bounded bug fixes with clear acceptance criteria, test additions, behavior-preserving code simplification (`simplify-code`), scheduled tidying (`tidy-code`), typo/link fixes, review-comment remediation (`unblock-pull-request`), and policy-compliant dependency updates | Complete end-to-end; open ready PR or merge via policy-governed `merge-pull-request` |
| Tier 2 | Proposal-only | Architecture deepening candidates (`scan-architecture`), schema or contract additions, cross-module refactors, new reusable capabilities or switches, and behavior-changing cleanups, each only when no plan the owner approved and no issue that triage marked `agent-ready` covers it; listed work so covered is Tier 1 unless Tier 3 or "No silent authority expansion" below applies | Produce a draft pull request, ADR, or structured proposal issue; await human review before merge |
| Tier 3 | Human-intent mandatory | Unresolved product scope, ambiguous [work-item](https://github.com/melodic-software/standards/blob/main/standards/process/automation-glossary.md#work-item) requirements, competing design trade-offs, security or [trust root](https://github.com/melodic-software/standards/blob/main/standards/process/automation-glossary.md#trust-root) changes (`trust-root`), permission widening, secret/cost-control relaxation, and irreversible external mutations | Stop immediately at the upfront interview or intake gate (on an issue, `Work status` `needs-human` or `needs-owner-decision`; on a pull request, the `needs-human` label); never guess unspecified intent |

## Zero assumptions and upfront interview gate

- **Zero guessed product intent:** When an incoming work-item lacks concrete acceptance criteria or presents competing architecture choices (Tier 3), agents stop at intake/interview, post concise multiple-choice questions for the owner, hold the item (on an issue, set `Work status` to `needs-human` or `needs-owner-decision`; on a pull request, apply the `needs-human` label), and remove any triggering `needs-<noun>` [command label](https://github.com/melodic-software/standards/blob/main/standards/process/automation-glossary.md#command-label) unconditionally.
- **No silent authority expansion:** Capabilities may not loosen `components/runner-policy/policy.json`, `components/configuration-switches/switches.json` fail-closed cost gates, workflow permissions, or `trust-root` rulesets autonomously; any required adjustment enters Tier 2 as a draft pull request citing evidence.
- **Unconditional command-label cleanup:** Whether a Tier 1–3 capability run succeeds, emits a proposal, or halts at a human gate, it removes its triggering imperative `needs-<noun>` command label per [`label-taxonomy.md`](https://github.com/melodic-software/standards/blob/main/standards/process/label-taxonomy.md) so stalled items never loop.

## Unattended problem reporting

Product-intent holds (`needs-human` / `needs-owner-decision`) are distinct from environment or tooling faults. Every unattended [lane](https://github.com/melodic-software/standards/blob/main/standards/process/automation-glossary.md#lane), including a read-only [leg](https://github.com/melodic-software/standards/blob/main/standards/process/automation-glossary.md#leg) without `issue-write` permission, exposes a structured [harness problem](https://github.com/melodic-software/standards/blob/main/standards/process/automation-glossary.md#harness-problem) reporting channel (`harness_problems` in [stage](https://github.com/melodic-software/standards/blob/main/standards/process/automation-glossary.md#stage) output or an append-only problem sink) for missing context files, broken credentials, silent tool failures, permission denials, or runner faults. Harnesses persist those entries in `harnessProblems` of `ci-workflows`'s [`run-result.v1.json`](https://github.com/melodic-software/ci-workflows/blob/main/schemas/v1/agent-execution-result.schema.json) and telemetry artifacts—even when the agent works around the fault or exits before final output—so recurring friction feeds harness maintenance rather than silently vanishing or overloading `needs-human` holds.

## Related

- [`agent-safety.md`](https://github.com/melodic-software/standards/blob/main/standards/process/agent-safety.md): action-level safety rules, pinned force-push leases, and escalation boundaries.
- [`automation-glossary.md`](https://github.com/melodic-software/standards/blob/main/standards/process/automation-glossary.md): canonical control-plane, trust-root, and work-item vocabulary.
- [`autonomy-binding.md`](https://github.com/melodic-software/standards/blob/main/standards/process/autonomy-binding.md): repository binding instance mapping contract roles.
