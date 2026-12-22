# Comment policy

The org comment policy, as one file:
[`comment-policy.org.yaml`](comment-policy.org.yaml). The `comment-policy`
component in [`distribution/sync-manifest.yml`](../../distribution/sync-manifest.yml)
materializes it to `docs/conventions/comment-policy.org.yaml` in every sync
target. It holds what every repository shares: `comment_posture: necessary`,
`comment_lint: report` (advisory by default; a repository may tighten to
`block`), and the `comment_lint_allow` patterns for markers that
more than one repository uses, each with its reader's link.

## What reads it

The code-tidying plugin's resolver (`plugins/code-tidying/scripts/comment-settings.sh`
in [claude-code-plugins](https://github.com/melodic-software/claude-code-plugins))
reads it as the `org` layer, below the repository's own
`docs/conventions/comment-policy.yaml`. Its comment-lint hook and CI step, and
`/code-tidying:remove-comments`, take their posture and lint level from that
resolution. List keys are the union of both files, org entries first; a
repository file may tighten `comment_lint` or `comment_posture`, never loosen
them. Keys and value types:
[`comment-policy.schema.json`](https://github.com/melodic-software/claude-code-plugins/blob/main/plugins/code-tidying/schemas/comment-policy.schema.json).

## What goes where

- Here: a value every repository takes, and an allow pattern for a marker
  used in two or more repositories.
- A repository's own `docs/conventions/comment-policy.yaml`: its own allow,
  exclude and keep-opening entries, each with a linked reason. A repository
  with none has no such file.

## Changing it

Edit [`comment-policy.org.yaml`](comment-policy.org.yaml) and copy it byte for
byte to this repository's `docs/conventions/comment-policy.org.yaml`; standards
is the manifest source, not a sync target, so that copy is what its own lint
reads. Every reason above an allow entry is at most 2 comment lines and ends in
a link to the marker's reader or generator, the shape the lint accepts under
`necessary`. [`comment-policy.test.sh`](comment-policy.test.sh) fails when the
file holds a repository-specific key, a pattern misses its marker or matches an
ordinary comment, a reason breaks that shape, a sync target does not manage
the component, or the copy differs.

Rollback: remove the component from the targets and the manifest. Deselecting
a component never deletes its file
([lifecycle](../../distribution/README.md#lifecycle)), so each target then deletes its copy in a
repository pull request.
