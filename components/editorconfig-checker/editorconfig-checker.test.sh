#!/usr/bin/env bash
set -uo pipefail
root="$(git rev-parse --show-toplevel)"
# shellcheck source=harness/shell/lib.sh
source "$root/harness/shell/lib.sh"
# shellcheck source=components/lefthook/lib/stated-fix-helpers.sh
source "$root/components/lefthook/lib/stated-fix-helpers.sh"

cd "$root" || exit 1
config='.editorconfig-checker.json'

if command -v editorconfig-checker >/dev/null 2>&1; then
  run_ec() { editorconfig-checker "$@"; }
elif command -v ec >/dev/null 2>&1; then
  run_ec() { command ec "$@"; }
elif command -v ec-windows-amd64 >/dev/null 2>&1; then
  run_ec() { ec-windows-amd64 "$@"; }
else
  skip_suite 'editorconfig-checker not installed'
fi

run_ec -config "$config" components/editorconfig-checker/fixtures/good >/dev/null 2>&1
rc=$?
assert_exit 'good fixture exits 0' 0 "$rc"

out="$(run_ec -config "$config" components/editorconfig-checker/fixtures/bad 2>&1)"
rc=$?
assert_exit 'bad fixture exits 1' 1 "$rc"
assert_contains 'bad fixture reports the final-newline finding' "$out" 'newline'
assert_contains 'bad fixture reports the indent-style finding' "$out" 'indent style'

work="$(mktemp -d)" || exit 2
trap 'rm -rf "$work"' EXIT
export GIT_CONFIG_GLOBAL="$work/gitconfig" GIT_CONFIG_NOSYSTEM=1

check_stated_fix() {
  local job=standards-editorconfig label finding planted correct='one\n    two\n'
  assert_contains "$job says what to correct" "$(stated_text standards-editorconfig)" \
    'Correct what each line above names (whitespace, indentation, final newline or character set)'
  new_hook_consumer "$work"
  while IFS='|' read -r label finding planted; do
    printf '%b' "$planted" >"$consumer/notes.txt"
    expect_job_fails "$label" "$finding" "$job" notes.txt
    printf '%b' "$correct" >"$consumer/notes.txt"
    expect_stated_fix_passes "$label corrected" "$job" notes.txt
  done <<'CASES'
trailing whitespace|1: trailing whitespace|one \n    two\n
a tab|2: wrong indent style|one\n\ttwo\n
no final newline|final newline expected|one\n    two
the wrong character set|wrong character encoding|\0377\0376o\0000n\0000e\0000\n\0000
CASES
}
check_stated_fix

[[ $FAILED -eq 0 ]] || exit 1
