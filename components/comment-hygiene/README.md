# Comment hygiene

Detection policy for comments that carry deferred-work markers (`TODO`,
`FIXME`, `HACK`, `XXX`) or issue-tracker references. By the
[comment rule](../../standards/engineering/code-comments.md#what-goes-and-what-takes-its-place),
open work lives in an issue or a pull request, so each marker fails, with or without an
issue number. The [comment lint](../lefthook/comment-lint/comment-lint.sh) judges a `TODO`
the same way, in more languages and also behind code.
Both pass a comment that only mentions the word: in a link or a path, or after an article,
as in "flags a `TODO` that names none". Any other mention writes to-do.

`comment-hygiene-patterns.sh` is a source-only Bash library exposing
`chp::scan_text` for one text and `chp::scan_files` for many files at once.
The reusable `check-comment-markers` action in `ci-workflows` owns full-tree
execution. If the policy is delivered to a consumer, its support-code
destination is
`tools/shared/comment-hygiene/comment-hygiene-patterns.sh`, which
[`distribution/sync-manifest.yml`](../../distribution/sync-manifest.yml) sets and
may override per consumer; the file is upstream-owned and not edited downstream.

The policy deliberately avoids bare Jira-style `PROJ-123` matching because it
collides with technical tokens such as `UTF-8`, `SHA-256`, and CVE identifiers.
A concrete Jira consumer can justify a project-key-aware extension later.

`chp::scan_files` prints `<file><tab><line>:<kind>:<detail>` for each violation.
It returns 1 when there are violations and 2 when a file could not be read;
names that are not files are skipped. In a Markdown file only an HTML comment counts as a
comment, because `#` starts a heading there and `*` starts bold text or a list item. It hands a comment to the rules only if it
holds a marker word or a digit, because every rule needs one of the two; a new
rule that needs neither extends `has_marker_word_or_digit`.

`gh preflight check` leaves out the files that `conventions.commentPolicy.exclude` in
`automation.json` names, the list that the comment lint reads.

`fixtures/` and `comment-hygiene.test.sh` cover warnings, tracker forms, block
comments, URLs, and false-positive guards. They remain upstream contract inputs.
