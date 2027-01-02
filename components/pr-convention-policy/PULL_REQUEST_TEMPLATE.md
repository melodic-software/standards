<!--
Comments are instructions. Write the content, then delete the comment.
If content is still missing, write the state that the comment gives in quotes.
If the comment gives none, or the content will never come, delete the line or section. Whoever has the content later adds it back in the same place.
-->

## Summary

**What changed:** <!-- In a few sentences. -->
**Why:**

<!-- Diagram or before/after showing the change clearly to someone who won't read the code. Larger than one screen: publish it as a PR artifact and link it. -->

## Verification

<!-- One table row per acceptance criterion: Criterion, Result (Met, Not met or Unverified), Evidence (link into the PR artifact). Nothing checked at all: only "Unverified". GitHub shows its own checks; do not list them. -->

**Unverified:** <!-- Anything else that nobody checked, and why. -->

<!-- Images, videos, reports and long logs belong in a PR artifact (extension `github/gh-pr-artifact`; in GitHub Actions, the run publishes what the agent recorded, distinct from an ephemeral Workflow artifact), added after filing: `gh pr-artifact publish <number> 'evidence.md#evidence' --attach ./image.png --attach ./video.webm`. A single image may also be attached to the text itself: `gh pr edit <number> --attach ./image.png`. -->

## Risk

<!-- No known risk: replace the three lines with "None known". -->

**Reversibility:** <!-- Two-way door (rollback: how to revert), or one-way door (roll-forward only: why and mitigation). -->
**Blast radius:** <!-- What might go wrong, and how far it would reach. -->
**Loosened checks:** <!-- Tests, rules or limits that become weaker. -->

## Scope

**In scope:**
**Out of scope:** <!-- Non-goals: deliberate exclusions a reader could expect here. -->

## Alternatives considered

<!-- Rejected options that a reviewer would ask about, with the reason. -->

<!-- Closes #N, for each issue that this is meant to complete, even while criteria are Unverified. Other issues: mention them in a sentence. GitHub fills "Development" from the keyword and closes the issue at the merge into the default branch. -->
