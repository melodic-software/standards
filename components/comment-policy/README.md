# Comment policy

The org comment policy, as one file:
[`comment-policy.org.yaml`](comment-policy.org.yaml). The `comment-policy`
component in [`distribution/sync-manifest.yml`](../../distribution/sync-manifest.yml)
materializes it to `docs/conventions/comment-policy.org.yaml` in every sync
target. It holds what every repository shares: `comment_posture: necessary`,
`comment_lint: block`, and the `comment_lint_allow` patterns for markers that
more than one repository uses, each with its reader's link.

## What reads it

The comment lint's resolver,
[`comment-settings.sh`](../lefthook/comment-lint/comment-settings.sh), and the code-tidying
plugin's copy of it (`plugins/code-tidying/scripts/comment-settings.sh` in
[claude-code-plugins](https://github.com/melodic-software/claude-code-plugins))
read it as the `org` layer, below the repository's own
`docs/conventions/comment-policy.yaml`. The comment-lint hook and CI step, and
`/code-tidying:remove-comments`, take their posture and lint level from that
resolution. List keys are the union of both files, org entries first; a
repository file may tighten `comment_lint` or `comment_posture`, never loosen
them. Keys and value types:
[`comment-policy.schema.json`](https://github.com/melodic-software/claude-code-plugins/blob/main/plugins/code-tidying/schemas/comment-policy.schema.json).

## A repository outside the sync

A repository that the sync cannot reach opts in with one line in its
`docs/conventions/source-control.yaml`:

```yaml
standards_repository: melodic-software/standards
```

When that repository has no `comment-policy.org.yaml`, the
[lint in this repository](../lefthook/comment-lint/comment-lint.sh) reads the org file from this
folder as its `org` layer and prints
`melodic-software/standards:components/comment-policy/comment-policy.org.yaml` as
the source of its values. The repository then keeps only its own entries in
`docs/conventions/comment-policy.yaml`. Without the line, nothing here applies to it.

Check out `components/comment-policy` together with `components/lefthook`: in such a
repository the lint fails when the org file gives no valid level and posture.
[`comment-lint-ci.sh`](../lefthook/comment-lint/comment-lint-ci.sh) reads the line at the merge
base, so a pull request cannot opt itself out.

## Lua doc comments

The lint judges a Lua `---` comment as an ordinary comment, unlike the doc-comment forms
that [`comment-lint.py`](../lefthook/comment-lint/comment-lint.py) passes, such as `/**`.
A `---` line that is a tool directive, such as `---@diagnostic`, still passes.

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

Rollback: change the value in the org file, the copy and the pins in
[`comment-policy.test.sh`](comment-policy.test.sh). The next sync carries it to the
synced copies, and repositories outside the sync read it from here. Neither removing
the component from a target nor deleting the target's copy turns the policy off: a
repository whose `source-control.yaml` names `melodic-software/standards` then reads the
org file from this folder. Keep this folder while any repository names it.
