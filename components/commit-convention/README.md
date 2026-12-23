# Commit convention

The org commit-subject convention, as one file:
[`commit-convention.yml`](commit-convention.yml). The `commit-convention`
component in [`distribution/sync-manifest.yml`](../../distribution/sync-manifest.yml)
materializes it to `docs/conventions/source-control/commit-convention.yml` in
every sync target that manages it, which is the well-known path the guardrails resolver and
the source-control plugin read
([seam contract](https://github.com/melodic-software/claude-code-plugins/blob/main/docs/conventions/commit-convention/README.md)).
A repository therefore needs no `subject_pattern` key in its
`docs/conventions/source-control.yaml`; a key set there wins over this file.

## What reads it

- The guardrails `commit-msg-convention` git hook, through
  `resolve-convention-pattern.sh`: a local commit whose subject does not match
  `subject_pattern` is rejected. The file counts only when it is git-tracked.
- The guardrails Claude Code guard and the source-control plugin's drafting,
  through the same resolver and the same path.

The CI pull-request title gate (the ci-workflows `check-contract` action) takes
its types from this file, read from `main` of this repository at run time.
A list in `checks.prContract.types`, or a pattern in the repository's own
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
byte to this repository's `docs/conventions/source-control/commit-convention.yml`;
standards is the manifest source, not a sync target, so that copy is what its
own hook reads. A type change also changes `policy.json` in the same pull
request, and on merge it changes the title gate of every repository that sets
no types or pattern of its own.
[`commit-convention.test.sh`](commit-convention.test.sh) fails when the two
disagree, when the copy differs, when the resolver does not print the pattern
from a tracked file, or when the hook accepts or rejects the wrong subjects.

A repository that needs a different convention moves the component to
`locally-owned` in its manifest target block, per
[Escape hatches](../../distribution/ESCAPE-HATCHES.md#opting-a-repository-out-of-a-managed-component),
and tracks its own convention,
either at the same path or in `docs/conventions/source-control.yaml`, which the
guardrails resolver reads first. The pull-request title gate reads only the
latter. claude-code-plugins does the latter.

Rollback: remove the component from the targets and the manifest. Deselecting
a component never deletes its file
([lifecycle](../../distribution/README.md#lifecycle)), so each target then deletes its copy in a
repository pull request; until it does, the copy keeps enforcing.
