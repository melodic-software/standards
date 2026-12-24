#!/usr/bin/env bash
set -uo pipefail
root="$(git rev-parse --show-toplevel)"
# shellcheck source=harness/shell/lib.sh
source "$root/harness/shell/lib.sh"

cd "$root" || exit 1
rcfile='.shellcheckrc'

if ! command -v shellcheck >/dev/null 2>&1; then
  skip_suite 'shellcheck not installed'
fi
require_min_version shellcheck "$(shellcheck --version | awk '/^version:/ { print $2 }')" 0.12.0

shellcheck --rcfile="$rcfile" components/shellcheck/fixtures/good/Clean.sh >/dev/null 2>&1
rc=$?
assert_exit 'good fixture exits 0' 0 "$rc"

out="$(shellcheck --rcfile="$rcfile" components/shellcheck/fixtures/bad/Violations.sh.txt 2>&1)"
rc=$?
assert_exit 'bad fixture exits 1' 1 "$rc"
assert_contains 'bad fixture reports a default finding' "$out" 'SC2086'
assert_contains 'bad fixture reports an rcfile-enabled finding' "$out" 'SC2292'
assert_contains 'bad fixture reports the variable that single quotes leave unused' "$out" 'SC2034'
assert_not_contains 'rcfile turns SC2016 off' "$out" 'SC2016'

out="$(shellcheck --norc components/shellcheck/fixtures/bad/Violations.sh.txt 2>&1)"
assert_contains 'bad fixture triggers SC2016 without the rcfile' "$out" 'SC2016'

out="$(shellcheck --rcfile="$rcfile" components/shellcheck/fixtures/bad/PosixViolations.sh.txt 2>&1)"
rc=$?
assert_exit 'Bash syntax in an sh script exits 1' 1 "$rc"
assert_contains 'Bash syntax in an sh script is reported' "$out" 'SC3010'

advice="$(sed -n 's/^ *fail_text: "\(.*www\.shellcheck\.net.*\)"$/\1/p' components/lefthook/lint.yaml components/lefthook/lint-grouped.yaml)"
assert_eq 'both ShellCheck jobs of both lint slices give one advice' '1 4' "$(sort <<<"$advice" | uniq -c | awk '{ jobs += $1 } END { print NR, jobs }')"
assert_contains 'the advice says what is not a fix' "$advice" 'Not a fix: '

[[ $FAILED -eq 0 ]] || exit 1
