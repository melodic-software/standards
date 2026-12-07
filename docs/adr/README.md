# Architecture decision records

Durable, repository-specific architecture decisions. Create an ADR only when all three hold: reversing the choice later is costly, the choice would surprise a reader without context, and real alternatives shaped the outcome. Ephemeral plans, issues, and rollout status do not belong here.

## Convention

- Filename shape (`docs/adr/NNNN-kebab-case-title.md`), unique 4-digit numbers, H1 non-repetition of `NNNN`, and lifecycle `- Status:` values (`proposed`, `accepted`, or `superseded by [ADR-NNNN](NNNN-title.md)`) are mechanically enforced in `standards` by [`harness/contracts/check-repo-contracts.mjs`](https://github.com/melodic-software/standards/blob/main/harness/contracts/check-repo-contracts.mjs). Start from [`adr-template.md`](adr-template.md).
- An `accepted` ADR is an immutable historical record: never reuse, renumber, rename, or rewrite it; supersede it with a new ADR instead.
- Use a repository-qualified URL for cross-repository ADR links. Keep no manual or generated ADR index.
