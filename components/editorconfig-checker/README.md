# EditorConfig checker

Validation of repository text policy with
[editorconfig-checker](https://github.com/editorconfig-checker/editorconfig-checker).

The policy is the root-canonical
[`.editorconfig-checker.json`](../../.editorconfig-checker.json), which its
readers fetch from this repository at run time; it is not synced. It configures
the checker but does not own formatting policy: `.editorconfig` and
`.gitattributes` are the separate, atomic `repository-text` component.
Two checks are disabled, each with its reason:

- `EndOfLine`, `outside-limit`: `.gitattributes` (`* text=auto eol=lf`) is the byte normalization
  authority ([gitattributes `eol`](https://git-scm.com/docs/gitattributes#_eol)).
- `IndentSize`, `false-positive`: the check flags string data, such as heredoc help text, whose indentation
  is content ([`private-repo-inventory.sh:23-26`](../lychee/private-repo-inventory.sh#L23-L26)).

Repository-specific path exclusions are additive command inputs (`-exclude`)
supplied by execution; any other change is the complete override below.
`fixtures/` and `editorconfig-checker.test.sh` prove both conforming and failing inputs.

## Defaults, extensions and overrides

The ci-workflows `editorconfig-checker` composite and this repository's lefthook remote (`components/lefthook-base/lefthook-remote.yml`) read this file at run time. editorconfig-checker reads one config and has no include or extends, so a repository's own file replaces this one whole; with none, the readers pass this file (`-config`).

| Mode | What the repository commits | Result |
| --- | --- | --- |
| Default | nothing | this file alone |
| Extension | per-finding suppressions: the composite's additive `exclude` input | this file plus the suppressions |
| Complete override | its own root `.editorconfig-checker.json` | that file alone; nothing here applies |

A partial override has no native mechanism; a repository that needs one copies this file and edits it.
