# Review policy defaults

Organization-wide default review policy resolved beneath repository and per-folder overrides. Every review and risk-classification lane reads this file as its baseline layer alongside the three-tier matrix in [`autonomy-boundaries.md`](https://github.com/melodic-software/standards/blob/main/standards/process/autonomy-boundaries.md) and the lane split in [`REVIEW.md`](https://github.com/melodic-software/standards/blob/main/REVIEW.md). All links are absolute because consuming repositories read this document from `main`.

## Owner stop contract

Human intervention (`needs-human` on a pull request, or `needs-owner-decision` on an issue) is reserved strictly for three standing stop conditions:

1. **Intent or vision change:** Original intent or vision changes, or the work item cannot answer an intent question.
2. **Intent-altering primary design change:** A finding during implementation forces a primary design change that alters settled owner intent or vision (purely structural or architectural changes that stay within settled intent are Tier 2 under **Architecture (`design-change`)** below).
3. **Critical security or billing risk:** A real HIGH or CRITICAL security risk (leaked secrets or tokens, account compromise, privilege escalation, untrusted input reaching credentialed execution) or anything that can bill the owner, especially in public repositories.

Routine, verified work that stays inside settled intent and threat boundaries moves autonomously through checks, review, unblocking, and merge without waiting on a human.

## Four-axis default policy

Review lanes and semantic risk classifiers evaluate changes across four axes:

- **Risk (`security-critical`, `cost-risk`):** Judge real security exposure, credential and token-broker integrity, trust-root modifications, and metered billing or compute risk against the repository's plain-English threat model rather than relying solely on filename regexes or diff size. Friction holds (path, bot-author, or pin ceremonies that guard only against the owner's own actors) are not human stop reasons; takeover-set controls (trusted triggers, kill switches, token minting, trusted-actor lists, `CODEOWNERS`, submodules, and fail-closed cost gates) remain full-severity controls. Every workflow job names a runner role ([Runner selection](https://github.com/melodic-software/standards/blob/main/standards/engineering/github-actions-workflows.md#runner-selection)), never a machine label except for the documented public-repository exceptions, and private repositories may use only the plan's included compute ([`github-iac` ADR 0025](https://github.com/melodic-software/github-iac/blob/main/docs/adr/0025-spend-nothing-on-github-beyond-plan-with-bounded-overflow.md)); flag any job that names an undocumented machine label or adds a run to private repositories without a stated need.
- **Architecture (`design-change`):** Enforce documented structural invariants (module boundaries, pure-vs-I/O separation, vertical-slice isolation, harness and vendor neutrality, and schema or wire-contract compatibility). A change that alters one of them is Tier 2 of the [autonomy boundaries](https://github.com/melodic-software/standards/blob/main/standards/process/autonomy-boundaries.md): an agent that did not write it decides from evidence.
- **Decisions (`intent-change`):** Escalate changes that alter intent, product scope or user-facing contract semantics and are not covered by an owner-approved plan or an `agent-ready` work item. A choice between technical options is no reason to escalate: judge its evidence.
- **Break-glass (`break-glass`):** Permit scoped relaxation of non-security pre-land ceremony during verified active incidents—such as red-`main` recovery or revert pull requests and urgent security-patch fixes—when verified against trusted default-branch rules and labeled `break-glass`. Break-glass never waives security findings, secret or credential checks, or billing gates, and never self-approves untrusted policy edits.

## Policy cascade and file conventions

Review and classification lanes resolve policy layers strictly from the default branch, never from the pull request's head or another base branch:

1. **Organization defaults:** `standards/review/policy-defaults.md` (this file).
2. **Repository root policy:** `docs/review/policy.md` (backward-compatible fallback: `docs/review/owner-threat-model.md`). States the system's plain-English description and overrides across the four axes (**Risk**, **Architecture**, **Decisions**, **Break-glass**).
3. **Nested directory policy:** `REVIEW-POLICY.md` in any directory, loaded **only** when the pull-request diff touches files under that directory.

**Policy self-edits:** Any pull request modifying `docs/review/**`, `**/REVIEW-POLICY.md`, `REVIEW.md`, or `CODEOWNERS` sets `policySelfEdit: true`. It needs a passing code review and security review, and an agent session that did not write it merges it by hand. No code checks that it is another session, because all sessions use the same GitHub account, and a repository's own merge automation may merge such a change before a session does. Where Tier 3 of the [autonomy boundaries](https://github.com/melodic-software/standards/blob/main/standards/process/autonomy-boundaries.md) applies too, it waits for the owner. A pull request may never weaken or bypass the policy governing its own merge.

## Rapid security-patch and Dependabot batch fast-track

Dependency and security-patch routing delegates to [`components/dependabot-policy/README.md`](https://github.com/melodic-software/standards/blob/main/components/dependabot-policy/README.md#merge-tiers-for-dependabot-pull-requests) and `components/dependabot-policy/policy.json` as the single source of truth:

- **Zero human wait on Dependabot:** Merge-tier classification, auto-merge eligibility, `reviewOnly` controls, deploy-repository exceptions, and agent-session fallback follow [`components/dependabot-policy/README.md`](https://github.com/melodic-software/standards/blob/main/components/dependabot-policy/README.md#merge-tiers-for-dependabot-pull-requests) and [`components/pr-review/README.md`](https://github.com/melodic-software/standards/blob/main/components/pr-review/README.md#dependabot-updates); only a real HIGH or CRITICAL security finding, or a package update in a repository that turns package auto-merge off, stops for the owner.
- **Security advisory fast-track:** GitHub-reviewed global security advisories bypass cooldown soak natively. Batch security-patch pull requests fast-track through deterministic remediation (lockfile, parity, and stale-base sync that preserves Dependabot commit provenance without LLM branch pushes) and automated security review unless the patch alters primary architecture or introduces a real security or cost stop.

## Draft pull requests

Automated review lanes skip draft pull requests by default while repositories keep `prContract.draft: "allow"` so Tier 2 draft pull requests remain usable.
