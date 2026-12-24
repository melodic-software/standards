# ShellCheck

Static analysis policy for Bash scripts with
[ShellCheck](https://www.shellcheck.net/). The policy is the root-canonical
[`.shellcheckrc`](../../.shellcheckrc), which its readers fetch from this
repository at run time; it is not synced. It selects high-value optional
checks individually instead of enabling every subjective optional rule.

The dialect comes from the script's shebang, or from a `# shellcheck shell=`
directive above its first command.

The policy does not reach `run:` blocks in workflows and composite actions.
[actionlint](https://github.com/rhysd/actionlint/blob/main/rule_shellcheck.go)
and the `ci-workflows` composite-action check pass `--norc`, so SC2016 stays on
there.

Execution is owned by the ShellCheck action in `ci-workflows`; staged-file
feedback comes from the melodic-software/standards lefthook remote
(`components/lefthook/pipeline.yaml`). `fixtures/` and
`shellcheck.test.sh` prove both default and config-enabled diagnostics; the
test sets the oldest ShellCheck version it runs with.

## Defaults, extensions and overrides

The ci-workflows `shellcheck` composite and the melodic-software/standards lefthook remote ([SRP remotes](../lefthook/README.md)) read this file at run time. ShellCheck reads one config and has no include or extends, so a repository's own file replaces this one whole; with none, the readers pass this file (`--rcfile`).

| Mode | What the repository commits | Result |
| --- | --- | --- |
| Default | nothing | this file alone |
| Extension | per-finding suppressions: `# shellcheck disable=SCxxxx` directives | this file plus the suppressions |
| Complete override | its own `.shellcheckrc` (any, in the repository) | that file alone; nothing here applies |

A partial override has no native mechanism; a repository that needs one copies this file and edits it.
