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
require_min_version shellcheck "$(shellcheck --version | awk '/^version:/ { print $2 }')" 0.11.0

shellcheck --rcfile="$rcfile" components/shellcheck/fixtures/good/Clean.sh >/dev/null 2>&1
rc=$?
assert_exit 'good fixture exits 0' 0 "$rc"

out="$(shellcheck --rcfile="$rcfile" components/shellcheck/fixtures/bad/Violations.sh 2>&1)"
rc=$?
assert_exit 'bad fixture exits 1' 1 "$rc"
assert_contains 'bad fixture reports a default finding' "$out" 'SC2086'
assert_contains 'bad fixture reports an rcfile-enabled finding' "$out" 'SC2292'
assert_contains 'bad fixture reports the variable that single quotes leave unused' "$out" 'SC2034'
assert_not_contains 'rcfile turns SC2016 off' "$out" 'SC2016'

out="$(shellcheck --norc components/shellcheck/fixtures/bad/Violations.sh 2>&1)"
assert_contains 'bad fixture triggers SC2016 without the rcfile' "$out" 'SC2016'

advice="$(sed -n 's/^ *fail_text: "\(.*www\.shellcheck\.net.*\)"$/\1/p' components/lefthook/lint.yaml components/lefthook/lint-grouped.yaml)"
assert_eq 'both ShellCheck jobs of both lint slices give one advice' '1 4' "$(sort <<<"$advice" | uniq -c | awk '{ jobs += $1 } END { print NR, jobs }')"
directive="$(grep -o "# shellcheck shell=[a-z]*" <<<"$advice" | sort -u)"
assert_eq 'the advice names the sh directive' '# shellcheck shell=sh' "$directive"
assert_contains 'the advice says what is not a fix' "$advice" 'Not a fix: '

work="$(mktemp -d)" || exit 2
trap 'rm -rf "$work"' EXIT
body='if [ -n "$1" ]; then echo "$1"; fi'
printf '#!/bin/sh\n%s\n' "$body" >"$work/undeclared"
printf '#!/bin/sh\n%s\n%s\n' "$directive" "$body" >"$work/declared"
out="$(shellcheck --rcfile="$rcfile" "$work/undeclared" 2>&1)"
assert_contains 'an sh script without the directive is checked as Bash' "$out" 'SC2292'
shellcheck --rcfile="$rcfile" "$work/declared" >/dev/null 2>&1
assert_exit 'an sh script with the advised directive passes' 0 "$?"

[[ $FAILED -eq 0 ]] || exit 1
