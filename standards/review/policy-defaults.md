# Review policy defaults

Organization-wide default review policy resolved beneath repository and per-folder overrides. Every review and risk-classification lane reads this file as its baseline layer alongside the three-tier matrix in [`autonomy-boundaries.md`](https://github.com/melodic-software/standards/blob/main/standards/process/autonomy-boundaries.md) and the lane split in [`REVIEW.md`](https://github.com/melodic-software/standards/blob/main/REVIEW.md). All links are absolute because consuming repositories read this document from `main`.

## Owner stop contract

Work stops for the owner only for the reasons below, and only where no plan that the owner approved settles the case. An agent decides everything else, with evidence. Other pages link here and do not repeat the list.

- **Intent:** The goal, the scope or a matter of taste is missing or contradictory, or would change.
- **Hard to undo:** A technical choice or an outside action is hard to undo, or something the owner approved cannot be kept.
- **Planned acceptance:** The owner reserved the judgment of a finished result, for example by trying the finished product themselves. An agent never adds such a reservation. To a reviewer, one that is still open is neither a finding nor a reason to escalate.
- **User experience:** People would perceive or experience the result in a new or different way, and no baseline that the owner approved covers it, for example a specification, a prototype or a state accepted in a live session. An agent compares the result with the baseline and shows the evidence. A match does not wait; a deviation or an inconclusive comparison does. An obvious defect, such as a typo, is not a deviation: an agent corrects and verifies it.
- **Security:** A real high or critical risk, a weaker control over secrets, access or money, or a looser review rule or merge rule.
- **Cost:** Anything that can bill the owner beyond what they approved.
- **Standards and public voice:** A new, changed or removed rule in an organization-wide standard, a decision record or the meaning of a glossary term; or anything published in the owner's name beyond routine work records.

**Block early, ask last:** Work that will need the owner cannot merge from the moment this is known. The owner is asked when nothing is left to do without the answer. The request reaches them, says what to do and why, shows the result beside what was agreed, and gives a recommendation. Only the owner's answer ends the wait. It covers what they saw: after a later change to what they judged, they are asked again. The [pull request lifecycle](https://github.com/melodic-software/standards/blob/main/standards/process/issue-tracker.md#closing-pull-requests-and-pr-lifecycle) says how a pull request is held today.

## Four-axis default policy

Review lanes and semantic risk classifiers evaluate changes across four axes:

- **Risk (`security-critical`, `cost-risk`):** Judge real security exposure, credential and token-broker integrity, trust-root modifications, and metered billing or compute risk against the repository's plain-English threat model rather than relying solely on filename regexes or diff size. Friction holds (path, bot-author, or pin ceremonies that guard only against the owner's own actors) are not human stop reasons; takeover-set controls (trusted triggers, kill switches, token minting, trusted-actor lists, `CODEOWNERS`, submodules, and fail-closed cost gates) remain full-severity controls. Every workflow job names a runner role ([Runner selection](https://github.com/melodic-software/standards/blob/main/standards/engineering/github-actions-workflows.md#runner-selection)), never a machine label except for the documented public-repository exceptions, and no job in a private repository adds paid compute itself; flag any job that names an undocumented machine label or adds a run to private repositories without a stated need.
- **Architecture (`design-change`):** Enforce documented structural invariants (module boundaries, pure-vs-I/O separation, vertical-slice isolation, harness and vendor neutrality, and schema or wire-contract compatibility). A change that alters one of them is Tier 2 of the [autonomy boundaries](https://github.com/melodic-software/standards/blob/main/standards/process/autonomy-boundaries.md): an agent decides from evidence, unless the owner stop contract above reserves the choice.
- **Decisions (`intent-change`):** Escalate changes that alter intent, product scope or user-facing contract semantics and are not covered by an owner-approved plan or a work item that a trusted person [ordered with the label](https://github.com/melodic-software/standards/blob/main/standards/process/issue-tracker.md#order-the-label-runimplement). Such an item does not replace a baseline that the owner stop contract requires. Judge a choice between technical options by its evidence; it is a reason to escalate only where the owner stop contract above says so.
- **Break-glass (`break-glass`):** Permit scoped relaxation of non-security pre-land ceremony during verified active incidents—such as red-`main` recovery or revert pull requests and urgent security-patch fixes—when verified against trusted default-branch rules and labeled `break-glass`. Break-glass never waives security findings, secret or credential checks, or billing gates, and never self-approves untrusted policy edits.

## Policy cascade and file conventions

Review and classification lanes resolve policy layers strictly from the default branch, never from the pull request's head or another base branch:

1. **Organization defaults:** `standards/review/policy-defaults.md` (this file).
2. **Repository root policy:** `docs/review/policy.md` (backward-compatible fallback: `docs/review/owner-threat-model.md`). States the system's plain-English description and overrides across the four axes (**Risk**, **Architecture**, **Decisions**, **Break-glass**).
3. **Nested directory policy:** `REVIEW-POLICY.md` in any directory, loaded **only** when the pull-request diff touches files under that directory.

**Policy self-edits:** Any pull request modifying `docs/review/**`, `standards/review/**`, `standards/process/autonomy-boundaries.md`, `**/REVIEW-POLICY.md`, `REVIEW.md`, `CODEOWNERS` or `docs/conventions/source-control.yaml` sets `policySelfEdit: true`. After a passing code review and security review, an agent session merges it by hand, also the session that wrote it. The path alone never makes it wait for the owner. The merge-risk check compares what each changed rule means before and after: a looser review rule or merge rule waits for the owner, and so does one whose meaning is in doubt. A new link, name or layout does not. A repository cannot switch this check off for such a change. Every other reason in the owner stop contract still applies, for example a new or changed rule in an organization-wide standard. The policy is read from the default branch, so a pull request can never weaken or bypass the policy governing its own merge.

## Rapid security-patch and Dependabot batch fast-track

Dependency and security-patch routing delegates to [`components/dependabot-policy/README.md`](https://github.com/melodic-software/standards/blob/main/components/dependabot-policy/README.md#merge-tiers-for-dependabot-pull-requests) and `components/dependabot-policy/policy.json` as the single source of truth:

- **Zero human wait on Dependabot:** Merge-tier classification, auto-merge eligibility, `reviewOnly` controls, and agent-session fallback follow [`components/dependabot-policy/README.md`](https://github.com/melodic-software/standards/blob/main/components/dependabot-policy/README.md#merge-tiers-for-dependabot-pull-requests) and [`components/pr-review/README.md`](https://github.com/melodic-software/standards/blob/main/components/pr-review/README.md#dependabot-updates); only a real HIGH or CRITICAL security finding stops for the owner.
- **Security advisory fast-track:** GitHub-reviewed global security advisories bypass cooldown soak natively. Batch security-patch pull requests fast-track through deterministic remediation (lockfile, parity, and stale-base sync that preserves Dependabot commit provenance without LLM branch pushes) and automated security review unless the patch alters primary architecture or introduces a real security or cost stop.

## Draft pull requests

Automated review lanes skip draft pull requests by default while repositories keep `prContract.draft: "allow"` so Tier 2 draft pull requests remain usable.
