#!/usr/bin/env bash
set -uo pipefail
# shellcheck source=harness/shell/lib.sh
source "$(git rev-parse --show-toplevel)/harness/shell/lib.sh"
TEST_TMPDIR="$(mktemp -d)" || exit 2
trap 'rm -rf "$TEST_TMPDIR"' EXIT
trap 'exit 129' HUP
trap 'exit 130' INT
trap 'exit 143' TERM

expect_output() {
  local label="$1" token="$2"
  shift 2
  assert_contains "$label" "$("$@" 2>&1)" "$token"
}

expect_output "assert_eq emits PASS on match" "PASS:" assert_eq "eq" foo foo
expect_output "assert_eq emits FAIL on mismatch" "FAIL:" assert_eq "eq" foo bar
expect_output "assert_eq handles empty strings" "PASS:" assert_eq "eq" "" ""
expect_output "assert_eq handles multi-line values" "PASS:" assert_eq "eq" $'a\nb' $'a\nb'

expect_output "assert_contains matches substring" "PASS:" assert_contains "c" "hello world" "world"
expect_output "assert_contains fails on absence" "FAIL:" assert_contains "c" "hello" "world"
expect_output "assert_contains searches across lines" "PASS:" assert_contains "c" $'one\ntwo' "two"
expect_output "assert_not_contains passes on absence" "PASS:" assert_not_contains "nc" "hello" "world"
expect_output "assert_not_contains fails on presence" "FAIL:" assert_not_contains "nc" "hello" "ell"

expect_output "assert_exit passes on equal codes" "PASS:" assert_exit "ex" 0 0
expect_output "assert_exit fails on differing codes" "FAIL:" assert_exit "ex" 0 1

expect_output "assert_nonzero passes on non-zero rc" "PASS:" assert_nonzero "nz" 2
expect_output "assert_nonzero fails on zero rc" "FAIL:" assert_nonzero "nz" 0

expect_output "assert_silent passes on whitespace-only" "PASS:" assert_silent "s" "   "
expect_output "assert_silent fails on output" "FAIL:" assert_silent "s" "noise"

assert_command_fails "false exits non-zero" false
expect_output "assert_command_fails fails when the command succeeds" "FAIL:" assert_command_fails "cf" true
out="$(
  set -e
  shopt -s inherit_errexit
  assert_command_fails "errexit-safe" false
)"
assert_contains "assert_command_fails is safe under set -e" "$out" "PASS:"

out="$(
  skip_case "one case skipped" 2>&1
  printf 'continued\n'
)"
assert_contains "skip_case emits a SKIP marker" "$out" "SKIP:"
assert_contains "skip_case does not exit" "$out" "continued"

out="$(require_min_version tool 1.2.3 1.2.0 2>&1)"
assert_silent "require_min_version is silent when have > min" "$out"
out="$(require_min_version tool 1.2.0 1.2.0 2>&1)"
assert_silent "require_min_version allows the exact minimum" "$out"
out="$(require_min_version tool 1.2.0 1.10.0 2>&1)"
rc=$?
assert_contains "require_min_version skips when have < min" "$out" "SKIP:"
assert_exit "skip_suite exits 0 so the runner counts a skip, not a failure" 0 "$rc"
expect_output "require_min_version compares by version, not lexically" "SKIP:" require_min_version tool 1.9.0 1.10.0
out="$(require_min_version tool "" 1.0.0 2>&1)"
rc=$?
assert_contains "require_min_version errors on an unparsable (empty) version" "$out" "ERROR:"
assert_nonzero "require_min_version exits non-zero on an empty version" "$rc"
out="$(require_min_version tool nightly 1.0.0 2>&1)"
rc=$?
assert_contains "require_min_version errors on a non-numeric version token" "$out" "ERROR:"
assert_nonzero "require_min_version exits non-zero on a non-numeric version" "$rc"

tmp="$(mktemp "$TEST_TMPDIR/tmp.XXXXXX")" || exit 2
assert_file_exists "temp file exists" "$tmp"
expect_output "assert_file_absent fails on an existing file" "FAIL:" assert_file_absent "fa" "$tmp"
rm -f "$tmp"
assert_file_absent "removed file is absent" "$tmp"
expect_output "assert_file_exists fails on a missing file" "FAIL:" assert_file_exists "fe" "$tmp"

tmp="$(mktemp "$TEST_TMPDIR/tmp.XXXXXX")" || exit 2
printf 'a\nb\nc\n' >"$tmp"
expect_output "assert_line_count counts newlines" "PASS:" assert_line_count "lc" "$tmp" 3
expect_output "assert_line_count fails on a wrong count" "FAIL:" assert_line_count "lc" "$tmp" 2
expect_output "assert_line_count fails on a missing file" "FAIL:" assert_line_count "lc" "$tmp.missing" 0
rm -f "$tmp"

expect_output "assert_row_count counts matches" "PASS:" assert_row_count "rc" $'x1\nx2\ny3' 2 '^x'
expect_output "assert_row_count handles zero matches" "PASS:" assert_row_count "rc-zero" "no matches here" 0 '^x'
expect_output "assert_row_count fails on a wrong count" "FAIL:" assert_row_count "rc" $'x1\ny2' 2 '^x'

tmpd="$(mktemp -d "$TEST_TMPDIR/tmpd.XXXXXX")" || exit 2
make_repo "$tmpd/r"
assert_file_exists "make_repo initializes a git repo" "$tmpd/r/.git/HEAD"
rm -rf "$tmpd"

[[ $FAILED -eq 0 ]] || exit 1
