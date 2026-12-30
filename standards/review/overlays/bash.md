# Bash review overlay

Stack-specific review bars for shell scripts. The mechanically enforced posture
is owned by the [`shellcheck`][1] component, whose `.shellcheckrc` CI and the
melodic-software/standards lefthook remote run unless a repository has its own. It
enforces more than stock ShellCheck: double-bracket tests, `command -v` over
`which`, useless-`cat`, a default case, and errexit-suppression detection among
them. This overlay covers only reasoning-tier judgments ShellCheck does not make.
Severity labels are defined in [../README.md](../README.md).

Apply it to `.sh` and `.bash` files and to embedded shell. A workflow `run:`
block gets stock ShellCheck through actionlint, and so does one in a composite
action of `ci-workflows` through its own check; neither reads the component's
`.shellcheckrc`. A `run:` block in another repository's composite action, a
Dockerfile `RUN`, a Compose block, and a heredoc have no mechanical backstop, so
every bar below carries full weight there. Extracting embedded shell into a
co-located script (`code-quality.md` owns that bar) brings it under the component.

## Failure handling

- **`set -e` is not a safety net**: errexit silently does not fire when the
  failing command sits in an `if`/`while` test, in a `&&`/`||` chain other than
  the last command, is inverted with `!`, or, for a function, runs inside
  `$(...)`. A script leaning on `set -e` to halt before a destructive or
  irreversible step is fragile; the safety-critical path checks the status
  explicitly (`if ! cmd; then …`). Important; Critical when an unguarded failure
  proceeds to a destructive or irreversible action. The mechanically detectable
  suppression cases belong to the component. See the [Set builtin][3] and
  [BashFAQ 105][4].
- **pipefail-aware pipelines**: without `set -o pipefail` a pipeline's status is
  only its last command's, so a mid-pipe failure (a download that dies feeding an
  extract that succeeds) is masked. A pipeline carrying real data sets `pipefail`
  or inspects `PIPESTATUS`, captured immediately before the next command
  overwrites it. Important; Critical when the masked failure feeds a destructive
  or publishing step. See the [Set builtin][3].
- **Masked failure in a command substitution on a critical path**: the component
  leaves the general `var=$(cmd)` return check off as too noisy, so a swallowed
  failure inside a substitution on a correctness- or safety-critical path is
  review's job: `backup=$(mktemp -d); cp -a "$src" "$backup"; rm -rf "$src"`
  destroys the source with no backup if `mktemp` failed: the copy to an empty
  destination fails silently and the removal still runs. Important; Critical on a
  destructive path. See [SC2312][5].

## Resources and safety

- **Cleanup on every exit path**: temporary files and directories are created
  with `mktemp` (never a predictable `/tmp/$$` name) and removed by a
  `trap … EXIT`, so an early exit or error does not leak them, least of all one
  holding sensitive data. Important when the temp may hold sensitive data or the
  script has early-exit paths; Suggestion for a trivially short-lived helper. See
  the [Google shell style guide][6] and [BashPitfalls][7].
- **Dangerous idioms**: flag the shell shape, then defer the principle: an
  `eval` or `bash -c` built from data not fully under the author's control
  (`security.md` owns injection); a `rm -rf` or `cd … && rm -rf ./*` on a
  variable path with no `${var:?}` or non-empty guard; a `curl … | bash` running
  unpinned remote code (`security.md` owns supply chain). Critical on these
  paths, in every folder and in a script without an extension: [SC2115][8] and the
  [banned commands][13] catch only [some shapes in some files][14].

## Portability and shape

- **Quote for intent, with arrays**: the component flags an unquoted expansion
  mechanically but cannot tell a bug from deliberate word-splitting. When
  splitting is genuinely intended, the fix is a bash array (`cmd "${args[@]}"`),
  not a `# shellcheck disable=SC2086`. A disable on an expansion carrying a path
  or filename is a latent defect. Important; Critical when the value is
  attacker- or environment-influenced. See the [Google shell style guide][6] and
  [BashPitfalls][7].
- **Right dialect for the shebang**: a script using bash-only features
  (`[[ ]]`, arrays, `${var//}`) under a `#!/bin/sh` shebang breaks on dash or
  ash. ShellCheck takes the dialect from the shebang and reports them, but a
  `# shellcheck shell=` directive above the first command wins over the shebang.
  A sourced file without a shebang needs that directive. Flag a `shell=bash`
  directive in a script that `sh` runs to its end: it hides the break.
  `cross-platform.md` owns shell portability. Important.
- **Past the shell threshold**: a script that has grown non-straightforward
  control flow, nested data structures, or heavy string or arithmetic parsing
  should be rewritten in a structured language, not extended. Suggestion,
  escalating to Important when the script is a maintenance or security liability.
  `code-quality.md` owns the god-file and embedded-script bars. See the
  [Google shell style guide][6] on when to use shell.

## Date and time

The shared [date-time criteria](../date-time.md) own the semantic and storage
contract. This overlay owns only what a shell script should do itself.

- **Keep portable output explicit and UTC**: for a portable current timestamp,
  use a fixed locale and POSIX `date`, for example
  `LC_ALL=C date -u '+%Y-%m-%dT%H:%M:%SZ'`. GNU `date -d`, `--iso-8601`,
  `--rfc-3339`, `%N`, and `%:z` are extensions; each use needs a declared,
  tested compatible runtime rather than being treated as POSIX-portable. See
  POSIX [`date`][10] and GNU's [option][11] and [format guidance][12].
- **Do not make `date` a business-calendar engine**: reject natural-language
  input and ambiguous abbreviations on correctness-critical paths. Parsing,
  named-zone conversion, recurrence, or civil-time arithmetic belongs in a
  structured runtime with a documented time-zone library once it passes the
  shell threshold.
- **Do not inherit the machine's local zone**: when local reporting is truly
  required on a known platform, set `TZ` for the individual command and verify
  that the deployed system contains the requested IANA data. `TZ` chooses the
  conversion context; it does not make a missing database appear. Otherwise use
  `-u`.
- **Delegate elapsed-time correctness**: portable shell has no standard
  monotonic-clock interface. A timeout, retry budget, or deadline whose
  correctness must survive wall-clock adjustment belongs in a runtime with a
  documented monotonic API, not arithmetic over `date` output.

## Testing

- **Tests for non-trivial scripts**: a script with real branching, parsing, or a
  safety-critical or destructive path has tests that execute it. Framework and
  placement are repository-specific; a common external option is [bats-core][9].
  Rewriting past the shell threshold is the alternative when a script has outgrown
  shell. General coverage is owned by `testing.md`.
- **Run the script under test, do not source it**: a test for a script with
  top-level behavior invokes it as a subprocess. Sourcing it runs that
  top-level code inside the test shell, which causes false passes and side
  effects. Important.
- **Print the working directory with `printf` in fixtures**: a test fixture uses
  `printf '%s\n' "$PWD"` instead of bare `pwd`, which secret scanners
  (GitGuardian) misread.

[1]: https://github.com/melodic-software/standards/tree/main/components/shellcheck
[3]: https://www.gnu.org/software/bash/manual/html_node/The-Set-Builtin.html
[4]: https://mywiki.wooledge.org/BashFAQ/105
[5]: https://github.com/koalaman/shellcheck/wiki/SC2312
[6]: https://google.github.io/styleguide/shellguide.html
[7]: https://mywiki.wooledge.org/BashPitfalls
[8]: https://github.com/koalaman/shellcheck/wiki/SC2115
[9]: https://github.com/bats-core/bats-core
[10]: https://pubs.opengroup.org/onlinepubs/9799919799/utilities/date.html
[11]: https://www.gnu.org/software/coreutils/manual/html_node/Options-for-date.html
[12]: https://www.gnu.org/software/coreutils/manual/html_node/General-date-syntax.html
[13]: https://github.com/melodic-software/standards/blob/main/components/ast-grep/README.md#banned-commands
[14]: https://github.com/melodic-software/standards/blob/main/standards/engineering/enforceability-tiers.md#partly-enforced
