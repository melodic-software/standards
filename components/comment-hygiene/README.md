# Comment hygiene

Detection policy for comments that carry deferred-work markers (`TODO`,
`FIXME`, `HACK`, `XXX`) or issue-tracker references. Outstanding work belongs
in a visible tracker, not a comment that silently rots. A `TODO` that names
its issue, `TODO(#123)` or `TODO(owner/repo#123)`, already points at the
tracker and passes: the `necessary` posture's
[floor](https://github.com/melodic-software/claude-code-plugins/blob/main/plugins/code-tidying/README.md#option-details)
keeps `TODO(#issue)`, and the
[comment lint](../lefthook/comment-lint/comment-lint.sh) passes both forms.
A bare `TODO`, and `FIXME`, `HACK` or `XXX` in any form, still fails. The comment
lint also fails a `TODO` without an issue when a link or a directive stands beside it;
a comment that only mentions the word writes to-do.

`comment-hygiene-patterns.sh` is a source-only Bash library exposing
`chp::scan_text`. The reusable `check-comment-markers` action in `ci-workflows`
owns full-tree execution. If the policy is delivered to a consumer, its
support-code destination is
`tools/shared/comment-hygiene/comment-hygiene-patterns.sh`, which
[`distribution/sync-manifest.yml`](../../distribution/sync-manifest.yml) sets and
may override per consumer; the file is upstream-owned and not edited downstream.

The policy deliberately avoids bare Jira-style `PROJ-123` matching because it
collides with technical tokens such as `UTF-8`, `SHA-256`, and CVE identifiers.
A concrete Jira consumer can justify a project-key-aware extension later.

`fixtures/` and `comment-hygiene.test.sh` cover warnings, tracker forms, block
comments, URLs, and false-positive guards. They remain upstream contract inputs.
