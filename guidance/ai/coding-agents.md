# Coding agents

## Any stage

- Keep humans on planning and intent and delegate the rest. Align intent up front into an agent-ready work-item contract, then let an autonomous pipeline carry it to merge and beyond, stopping for a human only where the [owner stop contract](https://github.com/melodic-software/standards/blob/main/standards/review/policy-defaults.md#owner-stop-contract) says so.

## Interview and plan

- Start from intent captured exactly, confirming understanding and asking whether to rethink a prescribed solution. Scale discovery, planning, and verification to task uncertainty and blast radius, covering code, history, and outside sources where needed and skipping stages that add no signal. Choose the workflow with the fewest turns, tokens and wall time that still gives an accurate signal, and flag when implementation proves the plan wrong.

## Design and operate

- Keep only the human-in-the-loop stages (discovery, requirements, design, planning, writing work items) in interactive local sessions. Hand implementation, testing, review and shipping to unattended CI automation, which routes problems back as needs-human, unless a step needs a local dependency.
- Widen autonomy iteratively behind guardrails, and remove the human only where reliable verification exists. Classify each mechanism as a brake or an accelerator and balance them, since agents produce fast work with a maintenance cost. Oversight interjects before work that would have to be reverted, not after.

## Build and review

- Fence an agent to its assigned scope and stop when the asked work is done, while still investigating adjacent options in the area. An audit or cleanup covers every file in scope, never a sample. Fix a blocking or serious defect now; handle any other found defect as team.work-item-flow says, and in unattended or read-only runs report tooling or environment defects through the structured `harnessProblems` channel ([`autonomy-boundaries.md`](https://github.com/melodic-software/standards/blob/main/standards/process/autonomy-boundaries.md#unattended-problem-reporting)) rather than dropping them or overloading `needs-human` holds.
- Make the real behavior correct for every valid input rather than special-casing the values a test uses, and reach green without deleting, skipping, loosening or rewriting a test; when a test itself looks wrong, say so in the change instead. Reviewers flag either as a solution fitted to the tests ([`ai-generated-code.md`](https://github.com/melodic-software/standards/blob/main/standards/review/ai-generated-code.md)).

## Operate

- In unattended runs, no permission prompt can block: an unexpected prompt is a signal to fail early. Reference only invocable commands, and keep command shapes plain where a harness checks each command before running ([`deterministic-work-execution.md`](https://github.com/melodic-software/standards/blob/main/standards/engineering/deterministic-work-execution.md#keep-agent-run-commands-plain)). On an item needing a human product decision, stop, push the work, post why, keep the branch, and apply a needs-human marker that blocks merge; for broken tools, missing context, or environment faults (even when worked around or in read-only legs), record structured entries via the unattended `harnessProblems` channel persisted to `run-result.v1.json` telemetry. Durably record every decision taken on a human's behalf and every gate relaxed, with how to undo it.
- An unattended lane never edits its shared checkout and never skips hooks; its workspace persists until whoever merges removes it. A scripted precheck stops it without spending tokens when there is nothing to do, and it checks remaining quota first. With nothing left, it stops outright, leaving no watchers burning tokens.
- An orchestrator inventories its agents and loops, confirms each finished, retries transient or ambiguous failures with a fresh worker before naming the human action needed (failing fast to escalation on deterministic errors such as missing credentials, denied permissions, or invalid contracts), and resumes every interrupted agent after a crash. It caps concurrent work by host CPU and memory and sizes limits to the task, not fixed turn or time caps. Long efforts run under a goal whose done condition is proven by command output, and an automated kill is reported and easy to resume.
