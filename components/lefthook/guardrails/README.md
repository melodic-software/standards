# Guardrails git hooks

The scripts behind [`guardrails.yaml`](../guardrails.yaml): a content scan for
secrets and machine-specific paths at pre-commit and pre-push, an author-identity
and commit-signature guard at pre-push, and a commit subject check at commit-msg.

## Clearing a content scan finding

- **Secret:** delete it, read it from the environment or a secret store, and
  rotate it if it was ever pushed or shared.
- **Text that only looks like a secret:** use a placeholder the pattern does not
  match. Nothing exempts one line: `gitleaks:allow` and `.gitleaksignore` work
  only in the [other scan](../../gitleaks/README.md#two-layers).
- **Machine-specific path:** use a portable path or an environment variable. A
  file that must hold such paths can be listed, as `<path><TAB><reason>`, in the
  repository's `docs/conventions/guardrails-content-exempt.tsv`. The scan reads
  that list from the default branch, and it never exempts a secret.

## Changing a secret pattern

Edit the rule in both files. `secret-patterns.test.sh` fails when they disagree.

- [`gitleaks-content.toml`](gitleaks-content.toml): the regex, the description
  and the lowercase `keywords`. Gitleaks tries the regex only on text that holds
  a keyword.
- [`secret-patterns.sh`](secret-patterns.sh): the same entry position in
  `SECRET_LABELS`, `SECRET_PATTERNS` and `SECRET_NEEDLES`. The scan without
  Gitleaks tries the patterns only on text that holds a needle.

## Commit subject pattern

The repository's own `subject_pattern`, in `docs/conventions/source-control.yaml`,
wins. With none, the hook uses the organization's
[`commit-convention.yml`](../../commit-convention/commit-convention.yml). A
personal `docs/conventions/source-control.local.yaml` changes neither.

## Author identity and commit signature

`pre-push-identity.sh` inspects only the raw commit headers of commits not yet
on the remote (`git rev-list` + `git cat-file --batch`, no per-commit crypto
subprocesses). It rejects empty, malformed, or placeholder author/committer
names and emails (such as `t@t.t`, `example.com`, `.invalid`, or `.local`).
When `git config --bool --get commit.gpgsign` is `true`, it also requires each
pushed commit to carry a `gpgsig` header; when `commit.gpgsign` is unset or
`false`, unsigned commits pass.
