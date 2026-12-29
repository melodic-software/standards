# Autonomy boundaries

The owner decides intent, vision, purpose and goals, critical security, and new costs. A script decides what is certain, and an agent decides what needs judgment, with evidence. Every automation [capability](https://github.com/melodic-software/standards/blob/main/standards/process/automation-glossary.md#capability) reads this boundary before taking write actions. All links are absolute because consuming repositories read this document from `main`.

That agents review and merge without a person is the owner's decision, not a research result. [DORA](https://dora.dev/capabilities/streamlining-change-approval/) supports peer review and automation over an external approval, but that page does not discuss AI reviewers. A [2026 study](https://arxiv.org/abs/2604.03196) advises that review agents add to human reviewers and do not replace them. [SLSA Source Level 4](https://slsa.dev/spec/v1.2/source-requirements) asks for two trusted persons, which this setup does not meet.

## Three-tier autonomy matrix

| Tier | Classification | Permitted actions | Termination and escalation rule |
| --- | --- | --- | --- |
| Tier 1 | Autonomous-safe | Deterministic checks (`run-checks`), bounded bug fixes with clear acceptance criteria, test additions, behavior-preserving code simplification (`simplify-code`), scheduled tidying (`tidy-code`), typo/link fixes, review-comment remediation (`unblock-pull-request`), and policy-compliant dependency updates | Complete end-to-end; open ready PR or merge via policy-governed `merge-pull-request` |
| Tier 2 | Agent-reviewed | Architecture deepening candidates (`scan-architecture`), schema or contract additions, cross-module refactors, new reusable capabilities or switches, and behavior-changing cleanups, each only when no plan the owner approved and no issue that triage marked `agent-ready` covers it; listed work so covered is Tier 1 unless Tier 3 or "No silent authority expansion" below applies | Produce a draft pull request or structured proposal issue that cites its evidence. An agent session that did not write it decides, marks it ready and merges it after its reviews pass |
| Tier 3 | Human-intent mandatory | Missing or conflicting intent, vision, purpose or goals; critical security, such as trust-root changes (the `trust-root` ruleset, `HOLD_PATH_FLOOR`, broker-read policy files on `main`), wider permissions or access, and a weaker control of secrets, trusted triggers, trusted accounts, kill switches or token minting; new or higher costs; irreversible external mutations; creating, superseding, or retiring ADRs and semantic glossary edits | Stop immediately at the upfront interview or intake gate (on an issue, `Work status` `needs-human` or `needs-owner-decision`; on a pull request, the `needs-human` label); never guess unspecified intent |

## Zero assumptions and upfront interview gate

- **Zero guessed product intent:** When the intent of a work item is missing or conflicting (Tier 3), agents stop at intake/interview, post concise multiple-choice questions for the owner, hold the item (on an issue, set `Work status` to `needs-human` or `needs-owner-decision`; on a pull request, apply the `needs-human` label), and remove any triggering `needs-<noun>` command label (defined in `melodic-software/github-iac` `Labels.cs`) unconditionally.
- **Technical choices are no intent gate:** An agent chooses between technical options with measurements or authoritative sources, records the reason, and goes on.
- **No silent authority expansion:** Capabilities may not loosen `components/runner-policy/policy.json`, `components/configuration-switches/switches.json` fail-closed cost gates, workflow permissions, or `trust-root` rulesets autonomously; any required adjustment is Tier 3. An agent may prepare it as a draft pull request that cites its evidence and carries the `needs-human` label.
- **Unconditional command-label cleanup:** Whether a Tier 1–3 capability run succeeds, emits a proposal, or halts at a human gate, it removes its triggering imperative `needs-<noun>` command label (defined in `melodic-software/github-iac` `Labels.cs`) so stalled items never loop.

## Unattended problem reporting

Product-intent holds (`needs-human` / `needs-owner-decision`) are distinct from environment or tooling faults. Every unattended [lane](https://github.com/melodic-software/standards/blob/main/standards/process/automation-glossary.md#lane), including a read-only [leg](https://github.com/melodic-software/standards/blob/main/standards/process/automation-glossary.md#leg) without `issue-write` permission, exposes a structured harness problem reporting channel (`harness_problems` in [stage](https://github.com/melodic-software/standards/blob/main/standards/process/automation-glossary.md#stage) output or an append-only problem sink) for missing context files, broken credentials, silent tool failures, permission denials, or runner faults. Harnesses persist those entries in `harnessProblems` of `ci-workflows`'s [`run-result.v1.json`](https://github.com/melodic-software/ci-workflows/blob/main/schemas/v1/agent-execution-result.schema.json) and telemetry artifacts—even when the agent works around the fault or exits before final output—so recurring friction feeds harness maintenance rather than silently vanishing or overloading `needs-human` holds.

## Related

- [`agent-safety.md`](https://github.com/melodic-software/standards/blob/main/standards/process/agent-safety.md): action-level safety rules, pinned force-push leases, and escalation boundaries.
- [`automation-glossary.md`](https://github.com/melodic-software/standards/blob/main/standards/process/automation-glossary.md): what the shared automation words mean.

## Named readers

- `melodic-software/standards` [`standards/README.md`](https://github.com/melodic-software/standards/blob/main/standards/README.md#standards-index), `standards/review/policy-defaults.md`, `standards/process/agent-prompt-overrides.md`, and `guidance/ai/coding-agents.md`: route automation capabilities and review policies to this boundary from `main`.
- Automation capabilities and unattended lanes in `melodic-software/ci-workflows` and `melodic-software/claude-code-plugins` before taking write actions.
