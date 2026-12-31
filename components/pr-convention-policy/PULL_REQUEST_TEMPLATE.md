<!--
Linkage (first line, plain text, no backticks):
Closes #<issue> | Refs: #<issue> | No related issue: <reason>
Fill every ## section below (target <=40 lines).
Full rules: https://github.com/melodic-software/standards/blob/main/standards/process/filing-prs-and-issues.md
-->

## Summary

<!-- What changes and why, in a sentence or two of problem context. -->

## Fix

<!-- The concrete change and how it addresses the problem. Accepted alias: ## Changes. -->

## Verification

<!-- Command-proof evidence: exact commands run and observed results for deterministic checks, plus any manual or person check performed. Images, videos, reports and long logs belong in a pull request artifact (extension `github/gh-pr-artifact`; in GitHub Actions, the run publishes what the agent recorded), added after filing: `gh pr-artifact publish <number> 'evidence.md#evidence' --attach ./image.png --attach ./video.webm`. A single image may also be attached to the text itself: `gh pr edit <number> --attach ./image.png`. -->

<!--
Optional sections (uncomment and include only when applicable):
## Related: Include when this change touches additional issues, PRs, or decision records beyond the line-1 linkage (one bullet per line, e.g. `- Refs: #<issue-number>`). For split issues, add `Siblings: #<n>, #<m>` and a one-line linked-issue summary. Omit when line-1 linkage already covers the PR.
## Loosened checks: Include only when this PR relaxes, widens, or exempts a check, threshold, or gate. Name each loosened check, its scope, why it is safe, and its re-tightening trigger.
## Follow-ups: Include only when deferring non-blocking work: one bullet per follow-up with an explicit advisory marker and linked issue when filed.
## Not verified: Include only when a check, platform, or runtime surface could not be verified here. State what was skipped, why, and where it will be verified.
-->
