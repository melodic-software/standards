# Governance process

Follow [How this is consumed](../standards/README.md#how-this-is-consumed)
to link prose standards and
[ADR 0012](../docs/adr/0012-keep-shared-code-in-one-home-and-reference-it-at-a-recorded-commit.md)
for [managed distribution](README.md#ownership-model).

## Cross-doc reconciliation before a normative-doc change merges

Before a change to any normative doc (a file stating a rule another doc cites
or assumes) merges, search the repository for other docs touching the same
concept and either reconcile the wording or cross-link the exception so no
silent contradiction remains
([`reference-dont-duplicate.md`](../standards/engineering/reference-dont-duplicate.md)).

Because the organization intentionally sets `required_approving_review_count`
to `0` for single-maintainer operation, this reconciliation is a required
author self-review gate stated in the PR description until an automated
cross-doc consistency check exists.

## Review-criterion graduation and retirement

When a linter, analyzer, or hook replaces a prose bullet in `REVIEW.md` or
`standards/review/`
([`enforceability-tiers.md`](../standards/engineering/enforceability-tiers.md)),
retiring the bullet is a required author self-review gate confirming that the
automated check:

- covers every case the prose bullet described without narrowing coverage; and
- is already merged and enforcing in every consumer the criterion reaches
  (sync PR merged for `managed` components; live in CI for native references).

Automated currency checks, graduation-candidate scans, and review-signal
feedback loops are deferred until criteria carry stable per-criterion IDs.
