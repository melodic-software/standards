# Architecture decision records

Where an architecture decision record (ADR) lives, how it is approved, and what its presence means. Mechanical rules (filename, unique/non-reused numbers, heading structure, forbidden metadata/dates, leftover admission test) are enforced in CI and preflight by [`components/adr-policy/`](https://github.com/melodic-software/standards/blob/main/components/adr-policy/README.md). Creating, rewriting, or retiring a record is Tier 3 ([autonomy boundaries](https://github.com/melodic-software/standards/blob/main/standards/process/autonomy-boundaries.md)).

## Qualification

Start each record from [the template](https://raw.githubusercontent.com/melodic-software/standards/main/components/adr-policy/template.md). The comment at its top holds the questions that decide whether a decision earns a record, and the format. Read the raw file: GitHub's page for it hides the comment.

## Place and name

- A record is `docs/adr/NNNN-kebab-title.md`. The folder holds records only: no index, README or template.
- A number is never reused or changed, even after its record is deleted, so gaps are normal.
- A record lives in the repository whose code enforces the decision. `melodic-software/control-hub` holds one only when no single repository enforces it.
- Cite another repository's record by its full URL.

## Active records, challengeable on evidence

Records in `docs/adr/` capture past weighed trade-offs as context to verify against live code and stated intent — never a binding mandate or an argument against modernization. During refactoring or modernization, check whether a record's premises still hold; when assumptions shift or live code supersedes the rationale, propose retiring or replacing the record instead of conforming to legacy prose.

A replaced or retired record is deleted, not marked, and the same work repoints or drops every citation of it, in all repositories.

This departs from [Nygard](https://www.cognitect.com/blog/2011/11/15/documenting-architecture-decisions), [AWS](https://docs.aws.amazon.com/prescriptive-guidance/latest/architectural-decision-records/adr-process.html), [Microsoft](https://learn.microsoft.com/en-us/azure/well-architected/architect-role/architecture-decision-record) and [Fowler](https://martinfowler.com/bliki/ArchitectureDecisionRecord.html), who keep the old record and mark it superseded. We delete it because nothing is lost that a reader needs: a replacement record keeps the dropped approach and its reason, and git keeps the old text. What remains is active context without status headers, not an unchallengeable rule. This is a judgment, not a measured result.

## Approval and pruning

- Mirroring [glossaries](https://github.com/melodic-software/standards/blob/main/standards/engineering/glossaries.md#use-and-upkeep), creating, rewriting, superseding, or retiring an ADR requires owner sign-off (Tier 3 per [autonomy boundaries](https://github.com/melodic-software/standards/blob/main/standards/process/autonomy-boundaries.md)). Agents never create, rewrite, or merge ADRs autonomously; they propose candidates for owner approval.
- Prune opportunistically whenever work touches a record or its subject, and review candidates in periodic read-only sweeps; unattended runs report candidates and never modify or delete ADRs on their own.
