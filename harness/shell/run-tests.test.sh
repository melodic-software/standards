#!/usr/bin/env bash
set -uo pipefail
root="$(git rev-parse --show-toplevel)"
# shellcheck source=harness/shell/lib.sh
source "$root/harness/shell/lib.sh"

runner="$root/harness/shell/run-tests.sh"
scratch="$(mktemp -d)" || exit 2
trap 'rm -rf -- "$scratch"' EXIT

suite() {
  printf '#!/usr/bin/env bash\n%s\n' "$2" >"$scratch/$1.test.sh"
}
run_suites() {
  local ci="$1" name
  shift
  local paths=()
  for name in "$@"; do paths+=("$scratch/$name.test.sh"); done
  CI="$ci" bash "$runner" "${paths[@]}" 2>&1
}

suite passing 'echo "PASS: [1] works"'
suite skipping 'echo "SKIP: engine not installed" >&2'
suite partial 'echo "PASS: [1] works"; echo "SKIP: one case needs an engine" >&2'
suite failing 'echo "FAIL: [1] broken" >&2'

out="$(run_suites '' passing skipping partial)"
rc=$?
assert_exit 'a local run accepts skips' 0 "$rc"
assert_contains 'a local run counts the skipped suite' "$out" '3 files: 2 passed, 0 failed, 1 skipped'
assert_contains 'a local run shows the skipped case of a passing suite' "$out" 'SKIP: one case needs an engine'

out="$(run_suites true passing)"
rc=$?
assert_exit 'a CI run with no skip passes' 0 "$rc"

out="$(run_suites true passing skipping)"
rc=$?
assert_nonzero 'a CI run fails on a skipped suite' "$rc"
assert_contains 'a CI run counts the skipped suite' "$out" '2 files: 1 passed, 0 failed, 1 skipped'
assert_contains 'the skip reason is shown' "$out" 'SKIP: engine not installed'

out="$(run_suites true partial)"
rc=$?
assert_nonzero 'a CI run fails on one skipped case in a suite that otherwise passes' "$rc"
assert_contains 'the skipped case is shown' "$out" 'SKIP: one case needs an engine'

out="$(run_suites '' failing)"
rc=$?
assert_nonzero 'a failing suite fails a local run' "$rc"

out="$(run_suites '' passing missing)"
rc=$?
assert_nonzero 'a suite that does not exist fails the run' "$rc"
assert_contains 'the missing suite is named' "$out" 'missing.test.sh (not found)'

mkfifo "$scratch/meeting"
suite waits_for_peer "read -r word <'$scratch/meeting'; echo \"PASS: [1] met \$word\""
suite is_the_peer "echo hello >'$scratch/meeting'; echo 'PASS: [1] sent'"
out="$(RUN_TESTS_JOBS=2 run_suites '' waits_for_peer is_the_peer failing passing)"
assert_contains 'suites run at the same time' "$out" '4 files: 3 passed, 1 failed, 0 skipped'
order="$(grep -oE '^(ok|FAIL)  .*' <<<"$out" | sed 's|.*/||')"
assert_eq 'results keep the order of the arguments' \
  $'waits_for_peer.test.sh\nis_the_peer.test.sh\nfailing.test.sh\npassing.test.sh' "$order"

out="$(RUN_TESTS_JOBS=none run_suites '' passing)"
rc=$?
assert_exit 'an unusable job count stops the run' 2 "$rc"
assert_contains 'the unusable job count is named' "$out" 'RUN_TESTS_JOBS must be a positive whole number'

git init -q "$scratch/no-suites"
out="$(cd "$scratch/no-suites" && CI='' bash "$runner" 2>&1)"
rc=$?
assert_exit 'a repository with no suite passes' 0 "$rc"
assert_contains 'a repository with no suite counts none' "$out" '0 files: 0 passed, 0 failed, 0 skipped'

mkdir "$scratch/no-suites/node_modules" "$scratch/broken"
printf 'echo "PASS: [1] works"\n' >"$scratch/no-suites/own.test.sh"
printf 'exit 1\n' >"$scratch/no-suites/node_modules/vendored.test.sh"
out="$(cd "$scratch/no-suites" && CI='' bash "$runner" 2>&1)"
assert_contains 'only suites outside node_modules run' "$out" '1 files: 1 passed, 0 failed, 0 skipped'
printf '#!/bin/sh\necho "find: planted" >&2\nexit 1\n' >"$scratch/broken/find"
chmod +x "$scratch/broken/find"
out="$(cd "$scratch/no-suites" && CI='' PATH="$scratch/broken:$PATH" bash "$runner" 2>&1)"
rc=$?
assert_exit 'a failed search for suites stops the run' 2 "$rc"
assert_contains 'the failed search is named' "$out" 'run-tests: could not list the suites'

[[ $FAILED -eq 0 ]] || exit 1
