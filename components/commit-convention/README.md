# Commit convention

The org commit-subject convention, as one file:
[`commit-convention.yml`](commit-convention.yml). No other repository holds a copy. A repository's own
`conventions.sourceControl.subjectPattern` in `automation.json` (canonical) or legacy
`subject_pattern` in `docs/conventions/source-control.yaml` during migration wins over this file
([seam contract](https://github.com/melodic-software/claude-code-plugins/blob/main/docs/contracts/commit-convention/README.md)).

## What reads it

- The [`commit-msg-convention`](../lefthook/guardrails/README.md#commit-subject-pattern) git hook:
  a local commit whose subject does not match `subject_pattern` is rejected.
- The guardrails Claude Code guard and the source-control plugin's drafting, where
  `automation.json` sets `conventions.standardsRepository: "melodic-software/standards"`
  (or legacy `docs/conventions/source-control.yaml` sets `standards_repository: melodic-software/standards`
  during migration).
  They read a local checkout: for this repository `STANDARDS_DIR`, or else the one Lefthook keeps
  in the clone.

The CI pull-request title gate (the ci-workflows `check-contract` action) takes
its types from this file, read from `main` of this repository at run time.
A list in `checks.prContract.types`, or a pattern in the repository's own
`automation.json` (`conventions.sourceControl.prTitlePattern` / `subjectPattern`) or legacy
`docs/conventions/source-control.yaml`, goes first.

## The value

`subject_pattern` is POSIX ERE: the twelve `title.allowedTypes`, an optional
scope (`requireScope: false`), an optional `!`, then a colon, a space and a description;
or a subject git writes itself (`Merge ...`, `Revert "..."`). The value is
single-quoted and contains no single quote, because the resolver strips one
quote pair and does no escape processing. `pr_title_pattern` defers to
`subject_pattern`.

## Changing it

Edit [`commit-convention.yml`](commit-convention.yml) and copy it byte for
byte to this repository's `docs/conventions/source-control/commit-convention.yml`,
which its own hook reads. A type change also changes `policy.json` in the same pull
request, and on merge it changes the title gate of every repository that sets
no types or pattern of its own.
[`commit-convention.test.sh`](commit-convention.test.sh) fails when the two
disagree, when the copy differs, when the resolver does not print the pattern
from a tracked file, or when the hook accepts or rejects the wrong subjects.

A repository that needs a different convention sets `conventions.sourceControl.subjectPattern` in
`automation.json` (canonical) or legacy `subject_pattern` in `docs/conventions/source-control.yaml`
during migration.
