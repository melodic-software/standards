Closes #

<!--
Complete the `Closes #` line above with the issue number to auto-close it on
merge, one closing keyword per issue (cross-repo:
`Closes <owner>/<repo>#<issue-number>`). Supported keywords are GitHub's:
https://docs.github.com/en/issues/tracking-your-work-with-issues/using-issues/linking-a-pull-request-to-an-issue

If this PR closes no issue (an orphan PR: drift sweep, hotfix, refactor),
replace that line with the no-issue escape and its reason, as plain text:

No related issue: <reason>

The reason is required. Write the escape without backticks: the gate masks
inline code spans before matching, so a backticked escape is invisible to it
and the PR draws the advisory `needs-issue-linkage` label anyway. The linkage
rule is advisory: the `check-contract` step inside `CI Status` leaves a comment and
the `needs-issue-linkage` label instead of failing. That step's output reports
the exact rule it applied and is authoritative over this comment.

Every `##` section below must be filled with real content. HTML comments like
this one are stripped before validation, so an untouched template is reported
as missing every section rather than passing vacuously.
Keep the filled body concise (target <=40 lines): lead with what changed and
command-proof verification; link long logs instead of pasting them. Never start
a line with a bare `#<n>` reference at column 0 (git strips `#`-led lines as
comments in squash commit messages).
-->

## Summary

<!-- What changes and why, in a sentence or two of problem context. Never open a line with a bare `#<n>` reference at column 0 (git strips `#`-led lines as comments in squash commit messages). -->

## Fix

<!-- The concrete change and how it addresses the problem. -->

## Verification

<!-- Command-proof evidence: exact commands run and observed results for deterministic checks, plus any manual or person check performed. Link long logs instead of pasting them. -->

## Related

<!--
Issues, PRs, or decision records this change touches without closing
(one bullet per line, e.g. `- Refs: #<issue-number>` — never a bare `#<n>` at column 0).
For split issues, add `Siblings: #<n>, #<m>` and a one-line linked-issue summary.
This section must not be empty: if nothing applies, say so in a sentence.
The no-issue escape goes on the body's first line, not in this section.
-->

<!--
Optional sections (uncomment and include only when applicable):

## Loosened checks
Include only when this PR relaxes, widens, or exempts a check, threshold, or gate.
Name each loosened check, its scope, why it is safe, and its re-tightening trigger.

## Follow-ups
Include only when deferring non-blocking work: one bullet per follow-up with an explicit advisory marker and linked issue when filed.

## Not verified
Include only when a check, platform, or runtime surface could not be verified here.
State what was skipped, why, and where it will be verified.
-->
