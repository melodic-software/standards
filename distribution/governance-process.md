# Governance process

Follow [How this is consumed](../standards/README.md#how-this-is-consumed)
to link to prose standards. [ADR 0012](../docs/adr/0012-keep-shared-code-in-one-home-and-reference-it-at-a-recorded-commit.md)
governs which files qualify for [managed distribution](README.md#ownership-model).

## Cross-doc reconciliation before a normative-doc change merges

A normative doc is any file in `standards/`, or elsewhere in this
repository, that states a rule another doc cites or assumes:
[`naming.md`](../standards/engineering/naming.md),
[`process/issue-tracker.md`](../standards/process/issue-tracker.md), and
[`review/code-quality.md`](../standards/review/code-quality.md) are
representative examples, not an exhaustive list.

Before a change to a normative doc merges, a cross-reference check confirms no
other doc in the catalog now contradicts the changed text: search the
repository for other files touching the same concept, and either reconcile
the wording or record the exception as an explicit cross-link. `naming.md`'s
general long-form-value rule and `github-iac`'s `LabelsGrammarTests.cs` commit-type-versus-label-vocabulary
carve-out are exactly the shape of gap this check exists to catch: two
normative docs stating related rules without a cross-link between them.
Closing that specific gap is tracked separately. A change that narrows or
restates a rule without this check risks the exact silent-contradiction
failure mode
[`reference-dont-duplicate.md`](../standards/engineering/reference-dont-duplicate.md)
names as a duplication smell.

**Ownership.** This organization keeps `required_approving_review_count` at
`0` everywhere, including this repository: a deliberate, recorded choice
against a mandatory second reviewer for a single-maintainer org. The
cross-reference check is therefore a self-review checklist item the author
performs before merging, not a delegated reviewer gate: the author runs the
check and states in the pull request that no other normative doc was left
contradicting the change. Until an automated check exists, this is the sole
control: treat it as required, not optional, precisely because nothing else
backstops it.

**Automation path.** Once the periodic cross-plugin-source consistency check
adopted for `claude-code-plugins` is running, extend the same pattern to this
repository's own normative docs so the check stops depending solely on
author diligence at merge time. That extension is future work; this document
records the requirement and its interim owner so the gap is a tracked
decision, not an unaddressed one.

## Review-criterion graduation and retirement

[`../standards/engineering/enforceability-tiers.md`](../standards/engineering/enforceability-tiers.md)
already says a finding climbs from reasoning-only prose toward mechanical
enforcement as far as its nature allows. This section is the missing other
half: what happens to the *prose bullet itself*, in `REVIEW.md` or a
`standards/review/` criterion, once the mechanization it describes
actually exists downstream.

Retiring the prose line is a **self-review checklist item the author
performs when landing the mechanization**, not a bespoke CI job, for the reason
given under [Ownership](#cross-doc-reconciliation-before-a-normative-doc-change-merges)
above. Before removing a criterion bullet because a linter,
analyzer, or hook now covers it, the author confirms in the pull request
that the automated check:

- actually covers the same cases the prose bullet described, not a narrower
  subset that would silently regress coverage;
- is already landed and enforcing in every consumer the criterion currently
  reaches. Removing the prose line before the automation exists downstream
  leaves those consumers with neither the check nor the reasoning that used
  to stand in for it, a real coverage gap, not a paperwork one.

**Ordering, not just presence.** A retirement is safe only after the
automated component has propagated to every consumer that still reads the
prose line: for a `managed` sync-manifest component that means the
materialization PR is merged in each enrolled target, not merely opened; for
a native-reference criterion it means the mechanized check is live in the
consuming repo's own CI.

**Not yet automatable.** A currency check (is a graduated criterion's
mechanization still enforcing what the retired prose described) and a
graduation-candidate scan (which criteria are ready to climb) both need a
stable per-criterion tag or ID to key off. None exists yet, so neither is a
CI job today. This is the same precondition the root `REVIEW.md`'s
`blocking` escalation tag already names for tag-selective enforcement: the
tagging groundwork comes first.

**Feedback loop.** What actually justifies a graduation-candidate scan
existing at all is a live signal that a criterion is (or isn't) worth its
prose: managed Code Review's own reaction counts and the self-hosted
`bughunter-severity` check-run JSON both carry a real per-finding usefulness
signal today, but nothing routes either back into revising `REVIEW.md` or a
`standards/review/` criterion. A criterion that fires constantly as a
false positive, or one that never fires at all, currently gets no different
treatment than one earning its keep. Closing this loop is itself gated on
the same per-criterion tag/ID scheme above (the signal has to attach to a
specific criterion to be actionable), so it stays recorded here as a
precondition, not built.
