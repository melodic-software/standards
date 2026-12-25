# Review instructions

Managed Code Review gives every review agent this file's contents as the
repository's review instructions. Its citations, the
`standards/review/<file>.md#<heading>` paths in parentheses, are not include
lines; "Depth" says which reviews follow them.

Review in this organization splits into two mutually exclusive scopes, so a
finding belongs to exactly one and is never reported twice. The **code-review
lane** applies the code-review scope below. The **security lane** (the
`security-review` stage of `on-pull-request-review.yml`) also receives this
file and applies only the security scope below.

A review running as a stage of `on-pull-request-review.yml` applies only the
scope its stage prompt names. Any other review, such as Managed Code Review or
a local review, applies both scopes unless it can see that `security-review`
completed on the current head.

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
so the cited file never reaches the review. The CI review does not follow one
either
([its prompt](https://github.com/melodic-software/ci-workflows/blob/main/packages/automation-core/src/capabilities/pull-request-review/code-review.md)).
A local review agent follows one into the full criterion, its severity
nuance, and its sources, resolving the path from the `standards` checkout
root: this repository's own root when `standards` reviews itself, or the
`--add-dir` mount root everywhere else.

A reviewed repository's `docs/review/README.md`, when present, indexes its
own per-concern review criteria, and a local review also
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
the `code-review` stage also applies the security lane scope below when
`security-review` does not run on the current head, whether it is disabled,
skipped as low-risk, or carried forward from an earlier pass. Its
`manifest.json` then has `security_reviewed_separately: false`.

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
  repository that turns package auto-merge off, and one with a real HIGH or
  CRITICAL security finding. An agent session decides on an update that needs
  an AI review and got none without a finding
  (`components/pr-review/README.md#dependabot-updates`). One whose updates are all
  non-major within the policy's `own`, `platform`, or `ecosystem` `trustTiers`,
  none a minor below 1.0 outside `own`, and none in the policy's `reviewOnly`
  security-critical list, merges once `CI Status` passes. Any other merges once
  `CI Status` passes and an automatic AI review of its current head finished
  without a finding, and a review of a security-critical dependency cites the
  threat-model control it checked. A change that adds an action from a community
  publisher says why no vendor action or `gh` or script step serves
  (`components/dependabot-policy/README.md#merge-tiers-for-dependabot-pull-requests`).
- A new or renamed type, key, label, command or file does not use a word that
  a glossary rejects for that meaning: an `Avoid` line of the entry with that
  meaning lists the word, or the word's own definition rules the meaning out.
  The glossaries are the shared one (`standards/process/automation-glossary.md`)
  and the reviewed repository's `GLOSSARY.md` files, which a root
  `GLOSSARY-MAP.md` lists, or its `docs/glossary.md`; a CI review
  reads them only from `.automation-context/glossary.md`. Without a glossary,
  or when the word has another meaning, report nothing. Report each word once,
  with the word to use instead, as a Suggestion (in CI a `warning` in the
  category `maintainability`). Never tag it `blocking`.
- A code comment with a link that the change adds goes when it restates the
  code or its source, explains a workaround, or points at a decision record of
  the reviewed repository. A doc comment goes when nothing outside the
  repository calls what it documents and no tool or program reads it (docs,
  command help, `//export`, checked JSDoc types). The comment lint judges all
  other comments; report nothing about those. Report the pattern once, with
  deletion as the fix, as a Suggestion (in CI a `warning` in the category
  `maintainability`). Never tag it `blocking`
  (`standards/review/code-quality.md#style`).
- Deduplicate findings at the pattern level: report a recurring pattern once
  with representative locations rather than repeating per-instance comments
  across the diff.
- On follow-up rounds, review new and changed hunks only and never reopen or
  re-raise already-closed, resolved, or dismissed findings on untouched hunks
  unless new edits reintroduce the defect.
- For a new or modified heuristic parser or guardrail, verify the allowlist-first
  invariant in Round 1 (explicit safe baseline before heuristic narrowing) rather
  than requesting ad-hoc denylist patches across multiple rounds.
- Apply the Review Convergence Circuit-Breaker once a pull request reaches its
  configured `loop.review-rounds` budget
  (`standards/process/filing-prs-and-issues.md#pull-request-lifecycle`): classify
  only regressions, crashes, security defects, or unmet acceptance criteria as
  blocking (`🔴 Important`); route speculative grammar edge cases on heuristic
  parsers as non-blocking (`🟡 Nit`) for a single follow-up hardening issue.
- Apply the four-axis default policy (**Risk**, **Architecture**,
  **Decisions**, **Break-glass**) and treat edits to `docs/review/**`,
  `**/REVIEW-POLICY.md`, `REVIEW.md`, or `CODEOWNERS` as policy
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
