# Architecture decision records

Where an architecture decision record (ADR) lives, what it contains, and what its presence means. Mechanical rules below (filename, unique/non-reused numbers, heading structure, forbidden metadata/dates, relative links, word ceiling) are enforced by [`components/adr-policy/`](../../components/adr-policy/check-adrs.mjs) ([`policy.json`](../../components/adr-policy/policy.json)) via `gh preflight` and CI. The [`/architecture:adr` skill](https://github.com/melodic-software/claude-code-plugins/blob/main/plugins/architecture/skills/adr/SKILL.md) owns when to write, rewrite and delete one.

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
- Aim for 120 to 220 words; more than 350 needs a reason. Leave out mechanics such as control flow, constants, file lists and rollout steps.
- Write no status line, date or amendment log.

## In the folder means in force

Every record in the folder is current. A replaced record is deleted, not marked, and the same work repoints or drops every citation of it, in all repositories.

This departs from [Nygard](https://www.cognitect.com/blog/2011/11/15/documenting-architecture-decisions), [AWS](https://docs.aws.amazon.com/prescriptive-guidance/latest/architectural-decision-records/adr-process.html), [Microsoft](https://learn.microsoft.com/en-us/azure/well-architected/architect-role/architecture-decision-record) and [Fowler](https://martinfowler.com/bliki/ArchitectureDecisionRecord.html), who keep the old record and mark it superseded. We delete it because nothing is lost that a reader needs: the current record keeps the dropped approach and its reason, and git keeps the old text. What remains can be read as current without checking a status. This is a judgment, not a measured result.
