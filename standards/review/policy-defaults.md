# Review policy defaults

Organization-wide default review policy resolved beneath repository and per-folder overrides. Every review and risk-classification lane reads this file as its baseline layer alongside the three-tier matrix in [`autonomy-boundaries.md`](https://github.com/melodic-software/standards/blob/main/standards/process/autonomy-boundaries.md) and the lane split in [`REVIEW.md`](https://github.com/melodic-software/standards/blob/main/REVIEW.md). All links are absolute because consuming repositories read this document from `main`.

## Owner stop contract

Human intervention (`needs-human` on a pull request, or `needs-owner-decision` on an issue) is reserved strictly for three standing stop conditions:

1. **Intent or vision change:** Original intent or vision changes, or the work item cannot answer an intent question.
2. **Midstream primary design change:** A finding during implementation alters intent, vision, or the primary design.
3. **Critical security or billing risk:** A real HIGH or CRITICAL security risk (leaked secrets or tokens, account compromise, privilege escalation, untrusted input reaching credentialed execution) or anything that can bill the owner, especially in public repositories.

Routine, verified work that stays inside settled intent and threat boundaries moves autonomously through checks, review, unblocking, and merge without waiting on a human.

## Four-axis default policy

Review lanes and semantic risk classifiers evaluate changes across four axes:

- **Risk (`security-critical`, `cost-risk`):** Judge real security exposure, credential and token-broker integrity, trust-root modifications, and metered billing or compute risk against the repository's plain-English threat model rather than relying solely on filename regexes or diff size. Friction holds (path, bot-author, or pin ceremonies that guard only against the owner's own actors) are not human stop reasons; takeover-set controls (trusted triggers, kill switches, token minting, trusted-actor lists, `CODEOWNERS`, submodules, and fail-closed cost gates) remain full-severity controls.
- **Architecture (`design-change`):** Enforce documented structural invariants (module boundaries, pure-vs-I/O separation, vertical-slice isolation, harness and vendor neutrality, and schema or wire-contract compatibility). Escalate primary-design changes that alter those invariants; settle local implementation means from evidence without human escalation.
- **Decisions (`intent-change`):** Escalate changes that alter product scope, user-facing contract semantics, or competing design trade-offs not covered by an owner-approved plan or an `agent-ready` work item.
- **Break-glass (`break-glass`):** Permit scoped relaxation of non-security pre-land ceremony during verified active incidents—such as red-`main` recovery or revert pull requests and urgent security-patch fixes—when verified against trusted default-branch rules and labeled `break-glass`. Break-glass never waives security findings, secret or credential checks, or billing gates, and never self-approves untrusted policy edits.

## Policy cascade and file conventions

Review and classification lanes resolve policy layers strictly from the default branch, never from the pull request's head or another base branch:

1. **Organization defaults:** `standards/review/policy-defaults.md` (this file).
2. **Repository root policy:** `docs/review/policy.md` (backward-compatible fallback: `docs/review/owner-threat-model.md`). States the system's plain-English description and overrides across the four axes (**Risk**, **Architecture**, **Decisions**, **Break-glass**).
3. **Nested directory policy:** `REVIEW-POLICY.md` in any directory, loaded **only** when the pull-request diff touches files under that directory.

**Fail-closed policy self-edits:** Any pull request modifying `docs/review/**`, `**/REVIEW-POLICY.md`, `REVIEW.md`, or `CODEOWNERS` sets `policySelfEdit: true`. It needs a passing code review and security review, and an agent session merges it by hand. The security review calls the owner only for a critical security risk. A pull request may never weaken or bypass the policy governing its own merge.

## Rapid security-patch and Dependabot batch fast-track

Dependency and security-patch routing delegates to [`components/dependabot-policy/README.md`](https://github.com/melodic-software/standards/blob/main/components/dependabot-policy/README.md#merge-tiers-for-dependabot-pull-requests) and `components/dependabot-policy/policy.json` as the single source of truth:

- **Zero human wait on Dependabot:** Qualifying `own`, `platform`, and `ecosystem` non-major updates merge directly on green `CI Status`. Major (`>=1.0`), `community`-tier, and `reviewOnly` security-critical updates merge once `CI Status` passes and an automatic AI review of the current head finished without a finding, citing the threat-model control checked for `reviewOnly` packages. A verdict comment can stop the merge but never release it. Exception: a repository where a merge can lead to a deploy may turn package auto-merge off, and a person then merges those updates. A person also decides on an update that needs an AI review when [no automatic review ran](https://github.com/melodic-software/standards/blob/main/components/pr-review/README.md#dependabot-updates) or it reported a finding.
- **Security advisory fast-track:** GitHub-reviewed global security advisories bypass cooldown soak natively. Batch security-patch pull requests fast-track through deterministic remediation (lockfile, parity, and stale-base sync that preserves Dependabot commit provenance without LLM branch pushes) and automated security review unless the patch alters primary architecture or introduces a real security or cost stop.

## Finding signal discipline

- **Pattern-level deduplication:** Comment once per recurring pattern with representative file and line locations instead of repeating per-instance comments across every occurrence in the diff.
- **No reopening closed findings:** On follow-up review rounds, inspect new and changed hunks only. Never reopen or re-raise findings already closed, resolved, or dismissed on untouched hunks unless new edits reintroduce the defect.
- **Draft pull requests:** Automated review lanes skip draft pull requests by default while repositories keep `prContract.draft: "allow"` so Tier 2 draft pull requests remain usable.
