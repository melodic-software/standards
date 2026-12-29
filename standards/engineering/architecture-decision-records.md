# Architecture decision records

Where an architecture decision record (ADR) lives, what qualifies as one, what it contains, how it is confirmed and approved, and what its presence means. Mechanical rules below (filename, unique/non-reused numbers, heading structure, forbidden metadata/dates, relative links, word ceiling) are enforced in CI and preflight by [`components/adr-policy/`](https://github.com/melodic-software/standards/blob/main/components/adr-policy/README.md). Creating, rewriting, or retiring a record is Tier 3 ([autonomy boundaries](https://github.com/melodic-software/standards/blob/main/standards/process/autonomy-boundaries.md)); the [`/architecture:adr` skill](https://github.com/melodic-software/claude-code-plugins/blob/main/plugins/architecture/skills/adr/SKILL.md) guides drafting and review.

## Qualification

A decision qualifies as an architecturally significant decision (ASD) only when **all three** hold:

1. **Hard to reverse:** a one-way door, cross-repository or wire contract, security or trust boundary, or high-blast-radius cross-cutting trade-off.
2. **Real alternatives weighed:** at least one viable alternative was evaluated and rejected for concrete reasons.
3. **Rationale not derivable from code:** a reader inspecting the code, types, schemas, linters, configuration, or tests cannot infer why this choice beat the rejected alternatives.

Two-way doors, local implementation choices, and rules already expressed or enforced by code, types, schemas, linters, or tests do not earn an ADR.

## Place and name

- A record is `docs/adr/NNNN-kebab-title.md`. The folder holds records only: no index, README or template.
- A number is never reused or changed, even after its record is deleted, so gaps are normal.
- A record lives in the repository whose code enforces the decision. `melodic-software/control-hub` holds one only when no single repository enforces it.
- Cite another repository's record by its full URL.

## Content

- The H1 states the decision, without its number, so a reader can apply it from the title alone.
- Two to four sentences give the situation, the decision and why it won.
- `## Considered options` gives each rejected option one line saying why it lost, including an earlier approach this decision replaced.
- `## Consequences` is optional and holds only what a reader would not infer.
- `## Confirmation` (recommended, aligned with MADR 4.0.0) links the executable fitness function, linter, schema, or test that enforces the decision rather than restating its mechanics.
- Aim for 120 to 220 words; more than 350 needs a reason. Leave out mechanics such as control flow, constants, file lists and rollout steps.
- Write no status line, date or amendment log.

## Active records, challengeable on evidence

Records in `docs/adr/` capture past weighed trade-offs as context to verify against live code and stated intent — never a binding mandate or an argument against modernization. During refactoring or modernization, check whether a record's premises still hold; when assumptions shift or live code supersedes the rationale, propose retiring or replacing the record instead of conforming to legacy prose.

A replaced or retired record is deleted, not marked, and the same work repoints or drops every citation of it, in all repositories.

This departs from [Nygard](https://www.cognitect.com/blog/2011/11/15/documenting-architecture-decisions), [AWS](https://docs.aws.amazon.com/prescriptive-guidance/latest/architectural-decision-records/adr-process.html), [Microsoft](https://learn.microsoft.com/en-us/azure/well-architected/architect-role/architecture-decision-record) and [Fowler](https://martinfowler.com/bliki/ArchitectureDecisionRecord.html), who keep the old record and mark it superseded. We delete it because nothing is lost that a reader needs: a replacement record keeps the dropped approach and its reason, and git keeps the old text. What remains is active context without status headers, not an unchallengeable rule. This is a judgment, not a measured result.

## Approval and pruning

- Mirroring [glossaries](https://github.com/melodic-software/standards/blob/main/standards/engineering/glossaries.md#use-and-upkeep), creating, rewriting, superseding, or retiring an ADR requires owner sign-off (Tier 3 per [autonomy boundaries](https://github.com/melodic-software/standards/blob/main/standards/process/autonomy-boundaries.md)). Agents never create, rewrite, or merge ADRs autonomously; they propose candidates for owner approval.
- Prune opportunistically whenever work touches a record or its subject, and review candidates in periodic read-only sweeps; unattended runs report candidates and never modify or delete ADRs on their own.
