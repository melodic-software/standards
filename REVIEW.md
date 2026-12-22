# Review instructions

Managed Code Review gives every review agent this file's contents as the
repository's review instructions. Its citations, the
`standards/review/<file>.md#<heading>` paths in parentheses, are not include
lines; "Depth" says which reviews follow them.

Review in this organization splits into two mutually exclusive scopes, so a
finding belongs to exactly one and is never reported twice. The **code-review lane**
(Managed Code Review, and any other review that reads this file) applies the
code-review scope below. The **security lane** (the `security-review` stage
of `on-pull-request-review.yml`) runs from its own security-only prompt, not
this file; the security scope below
records the split for every surface that does read this file, so the
code-review lane knows what to leave to the security lane, and a self-hosted
or local review agent applies the right section.

## Severity

This organization's criteria (`standards/review/` in `standards`) resolve
to three severities: **Critical**, **Important**, **Suggestion**. On this
surface's three markers:

| SSOT severity | Managed marker |
| --- | --- |
| Critical | 🔴 Important |
| Important | 🔴 Important |
| Suggestion | 🟡 Nit |

The 🟣 Pre-existing marker is not an SSOT severity: it is this surface's own
detection-time judgment of whether a finding predates the diff, orthogonal
to the three severities above, and no criterion assigns it.

A finding tagged `blocking` is always 🔴 Important here, whatever severity its
criterion would otherwise carry in context. `blocking` is this file's own
tag, not a severity a `standards/review/` criterion assigns.

## Depth

Managed Code Review does not follow a citation below: a citation is not an
include line
([Include other files in REVIEW.md](https://code.claude.com/docs/en/code-review-customize#include-other-files-in-review-md)),
so the cited file never reaches the review. A self-hosted or local review
agent follows one into the full criterion, its severity
nuance, and its sources, resolving the path from the `standards` checkout
root: this repository's own root when `standards` reviews itself, or the
`--add-dir` mount root everywhere else.

A reviewed repository's `docs/review/README.md`, when present, indexes its
own per-concern review criteria, and a self-hosted or local review also
reads the files there whose concern the change touches. Policy evaluation
layers organization defaults (`standards/review/policy-defaults.md`), the
repository's `docs/review/policy.md` (fallback `docs/review/owner-threat-model.md`),
and any nested `REVIEW-POLICY.md` in directories touched by the diff—read
strictly from the default branch, never the untrusted PR head. Those
repo-local paths resolve against the reviewed repository's root, not the
`standards` checkout or its `--add-dir` mount.

## Code-review lane scope

This lane owns every review dimension except security: correctness,
design, conventions, error handling, observability, tests, and
documentation. In automated CI (`ci-workflows` `review-pull-request.yml`),
the `code-review` stage never widens into security: when
`SECURITY_REVIEW_DISABLED` is `true`, no automated CI lane reports security
findings until the security lane is re-enabled, and when deterministic
`merge-risk` skips `security-review` on low-risk non-security diffs, that
skip is intentional. For interactive or local review agents and Managed Code
Review reading this file directly, omit security findings (vulnerabilities,
authorization or tenancy gaps, credential exposure, or injection) when the
repository's automated `security-review` lane covers the pull request's
current head, and apply the security-scope checks below only when no
automated security lane governs the repository or the reviewer is explicitly
invoked for a full-scope review.

Checks:

- A high-risk security action, such as authentication, an authorization
  failure, a privilege change, or sensitive-data access, has a matching
  audit-log entry (`standards/review/observability.md#logging`). This checks
  logging completeness; whether the action itself is safe is the security
  lane's question.
- A change that writes two or more related records, files, or state
  locations carries an atomicity mechanism spanning them: a transaction,
  an atomic rename, a constraint, or a compensation step. An
  interruption between steps must not leave state no code path expects
  (`standards/review/error-handling.md#atomicity`).
- No Dependabot pull request waits on a human, except a package update in a
  repository that turns package auto-merge off. One whose updates are all
  non-major (including `0.x` minors) within the policy's `own`, `platform`, or
  `ecosystem` `trustTiers`, and none in the policy's `reviewOnly`
  security-critical list, merges once `CI Status` passes. Any other (`>=1.0`
  major, `community` tier, or `reviewOnly`) merges on an AI review lane's
  `merge` verdict at its current head once `CI Status` passes, and a verdict on
  a security-critical dependency cites the threat-model control it checked. A
  change that adds an action from a community publisher says why no vendor
  action or `gh` or script step serves
  (`components/dependabot-policy/README.md#merge-tiers-for-dependabot-pull-requests`).
- Deduplicate findings at the pattern level: report a recurring pattern once
  with representative locations rather than repeating per-instance comments
  across the diff (`standards/review/policy-defaults.md#finding-signal-discipline`).
- On follow-up rounds, review new and changed hunks only and never reopen or
  re-raise already-closed, resolved, or dismissed findings on untouched hunks
  unless new edits reintroduce the defect
  (`standards/review/policy-defaults.md#finding-signal-discipline`).
- Apply the four-axis default policy (**Risk**, **Architecture**,
  **Decisions**, **Break-glass**) and treat edits to `docs/review/**`,
  `**/REVIEW-POLICY.md`, `REVIEW.md`, or `CODEOWNERS` as fail-closed policy
  self-edits (`standards/review/policy-defaults.md#four-axis-default-policy`).

## Security lane scope

This lane reports **only** security findings: vulnerabilities, missing
authorization or tenant scoping, exposed secrets or credentials, injection,
and their direct enablers. Everything else, including style, design,
correctness with no security impact, and test coverage, belongs to the
code-review lane; omit it.

Blocking invariants:

- A handler or endpoint that receives an object id (a path segment, body
  field, or query parameter) checks the caller is authorized for that
  specific record, not only that the id is well-formed. Tagged `blocking`
  (`standards/review/security.md#object-level-authorization`).
- A data-access path that reaches tenant-owned data carries an explicit
  tenant scope. Tagged `blocking`
  (`standards/review/multi-tenancy.md#tenant-scoped-data-access`).
- No secret, token, or credential is added to tracked source or config.
  Tagged `blocking` (`standards/review/security.md#secrets-and-credentials`).
- A query or process invocation built from external input is parameterized,
  never string-concatenated. Tagged `blocking`
  (`standards/review/security.md#trust-boundaries-and-injection`).
