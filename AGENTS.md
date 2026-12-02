# standards

## Code Review Rules

Each line names a rule CI does not enforce; the linked file states it in full.

- Org-wide criteria: [`REVIEW.md`](REVIEW.md), the org base review lanes read from `main`.
- Normative-doc changes reconcile every file that cites or assumes the rule before merge:
  [governance process](distribution/governance-process.md#cross-doc-reconciliation-before-a-normative-doc-change-merges).
- A new component brings its admission evidence:
  [component lifecycle](docs/component-lifecycle.md#admission-evidence).
- A new gate records its rollout in its admission change:
  [component lifecycle](docs/component-lifecycle.md#enforcement-rollout).
- Org policy lives here; agnostic audit tooling belongs in `claude-code-plugins`:
  [ownership boundaries](README.md#ownership-boundaries).
- Prose conventions reference an enforcing component instead of restating its rule:
  [standards](standards/README.md#how-this-is-consumed).
- A scheduled check fails its run on drift; only the zizmor fleet sweep also files an issue, in
  each flagged repository: [CI posture](README.md#ci-posture).

## Validation

Install and local gate commands: [Validation](README.md#validation).
