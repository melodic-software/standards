# Guardrails git hooks

The scripts behind [`guardrails.yaml`](../guardrails.yaml): a content scan for
secrets and machine-specific paths at pre-commit and pre-push, an author-identity
and commit-signature guard at pre-push, and a commit subject check at commit-msg.

## Clearing a content scan finding

- **Secret:** delete it, read it from the environment or a secret store, and
  rotate it if it was ever pushed or shared.
- **Secret in a path:** rename the file or folder. The scan judges the paths of
  new and renamed files, and its report withholds the name that holds the secret.
- **Text that only looks like a secret:** use a placeholder the pattern does not
  match. Nothing exempts one line: `gitleaks:allow` and `.gitleaksignore` work
  only in the [other scan](../../gitleaks/README.md#two-layers).
- **Machine-specific path:** use a portable path or an environment variable. A
  file that must hold such paths can be listed in the repository's
  `automation.json` under `conventions.sourceControl.contentScanExempt`
  (canonical), or in legacy `docs/conventions/guardrails-content-exempt.tsv`
  as `<path><TAB><reason>` during migration. The scan reads that list from the
  default branch (`automation.json` wins when present), and it never exempts a
  secret.

## What the scan leaves out

- **Built-in exemptions:** `builtin_exempt` and `secret_exempt` in
  [`content-scan.sh`](content-scan.sh) list the paths, such as `tests/fixtures/`
  and `*.env.example`, whose findings are dropped. Set
  `GUARDRAILS_BUILTIN_EXEMPTIONS=off` to scan them too, as a scan of an agent's
  patch must. Any value except `on` turns them off; without the variable they
  apply. The repository's own list of machine-specific paths applies either way.
- **Large files:** the scan reads a file over 1 MiB only when it is text and its
  added lines are at most 1 MiB. It names each file that it did not read.

## The home folder rule

A path that is tied to one person's machine is not valid anywhere else, so it must not reach a
repository, least of all a public one. One rule, `path-home-folder` in [`gitleaks-content.toml`](gitleaks-content.toml), finds
the home folder of a person as Linux, macOS, Windows, Git Bash and WSL write it. The hooks read it
on every text file, whatever its type.

- **Names that pass:** accounts of no person, such as `runner` or `Public`, and placeholders, such
  as `user` or `alice`. They are the last line of the rule. Add a name there only when it can belong
  to no real person.
- **Needs Gitleaks:** without it the scan stops, because nothing else reads the rule.
- **Test:** `home-folder-rule.test.sh` holds a path to find and a path to pass for each form. Add both
  when you change the rule.

## Refused text

`refused-text.sh` refuses a commit whose added lines, file names, message, author or committer
hold a text that must not leave the computer, such as the address of an account that is signed in to
an agent tool. The repository stores none of these texts.

- **Setting:** `guardrails.refusedTextCommand` in the Git configuration of the computer is a shell
  command that prints one text per line. Without the setting the check does nothing. When the
  command fails, the commit is refused.
- **What passes:** the address in the global `user.email`, also when the command prints it, and lines
  that a merged branch already holds.
- **Not covered:** text that is sent straight to GitHub, such as the body of a pull request.

## Changing a secret pattern

Edit the rule in both files. `secret-patterns.test.sh` fails when they disagree.

- [`gitleaks-content.toml`](gitleaks-content.toml): the regex, the description
  and the lowercase `keywords`. Gitleaks tries the regex only on text that holds
  a keyword.
- [`secret-patterns.sh`](secret-patterns.sh): the same entry position in
  `SECRET_LABELS`, `SECRET_PATTERNS` and `SECRET_NEEDLES`. The scan without
  Gitleaks tries the patterns only on text that holds a needle.

## Finding the sibling files

Each script looks for its siblings beside itself first, then in `../lib/`. The entry scripts load `check-lib.sh` from `./` or `../lib/`. `check-lib.sh` needs `missing-tool.sh`, `changed-ranges.awk`, and `nul-blob-paths.awk` in its own folder.

## Commit subject pattern

The repository's own `conventions.sourceControl.subjectPattern` in
`automation.json` (canonical) wins, falling back to legacy `subject_pattern` in
`docs/conventions/source-control.yaml` during migration. With none, the hook
uses the organization's
[`commit-convention.yml`](../../commit-convention/commit-convention.yml). A
personal `docs/conventions/source-control.local.yaml` changes neither.

## Author identity and commit signature

`pre-push-identity.sh` inspects only the raw commit headers of commits not yet
on the remote (`git rev-list` + `git cat-file --batch`, no per-commit crypto
subprocesses). As in the content scan, the remote-tracking refs say what is
there only when the push goes to the URL that the remote fetches from. Otherwise
`push-destination.sh` asks the destination with `git ls-remote`. The guard
rejects empty, malformed, or placeholder author/committer names and emails
(such as `t@t.t`, `example.com`, `.invalid`, or `.local`).
When `git config --bool --get commit.gpgsign` is `true`, it also requires each
pushed commit to carry a `gpgsig` header; when `commit.gpgsign` is unset or
`false`, unsigned commits pass.
