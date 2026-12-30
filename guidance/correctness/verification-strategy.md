# Verification strategy

## Design and build

- Settle assumptions and tool behavior with prototypes, safe probes and real runs (fallbacks included), not by reasoning about them.
  - Use your own tools on your own work.
  - Test a tool against large real-world input.
  - Test a pipeline end to end with tiny, trivial items that pass through every stage.

## Build and review

- Verify on the real installed artifact in the target environment, with evidence, before reporting done. Defer work for a platform you cannot run or test.

## Review

- Verify finished work against the original intent and written completion criteria through harness or CI checks on real state, reverting what is wrong and leaving a clean result that is not overengineered.
- Before merge, confirm acceptance criteria through automated checks and recorded evidence; reserve a separate fresh-context verifier for high-risk or non-mechanically-verifiable changes.
  - Fit the evidence to what the change touches: browser checks, screenshots, demo video, before-and-after comparisons.
  - Confirm visual evidence is feasible before building for it.
  - Publish evidence only once it is validated, and keep interim evidence on a temporary branch that is cleaned up afterwards.
- Verify UI alignment by pixel-level comparison on every page and screen, not by eye.

## Review and operate

- While editing, run only the tests and evals the change affects. Where the full test suite runs is [one separate rule](https://github.com/melodic-software/standards/blob/main/standards/process/filing-prs-and-issues.md#pull-request-lifecycle). Choose checks from change history, tool version changes and the changed files' types, not by inspecting content.
- In CI, run deterministic tests first, and hand off to agent-driven browser end-to-end verification only when they pass.
- Apply and test configuration changes from the feature branch before merge, so verification does not wait on the merge.
