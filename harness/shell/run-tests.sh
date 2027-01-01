#!/usr/bin/env bash
set -uo pipefail
# shellcheck source=harness/shell/with-test-git-settings.sh
source "$(dirname "${BASH_SOURCE[0]}")/with-test-git-settings.sh"

root="$(git rev-parse --show-toplevel 2>/dev/null || (cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd) )"

readonly DEFAULT_JOBS=4
jobs="${RUN_TESTS_JOBS:-$DEFAULT_JOBS}"
if [[ ! "$jobs" =~ ^[1-9][0-9]*$ ]]; then
  printf 'run-tests: RUN_TESTS_JOBS must be a positive whole number, got "%s"\n' "$jobs" >&2
  exit 2
fi

tests=()
if [[ $# -gt 0 ]]; then
  tests=("$@")
else
  found="$(find "$root" \( -name .git -o -name node_modules \) -prune -o -name '*.test.sh' -print | sort)" || {
    printf 'run-tests: could not list the suites in %s; the error is above\n' "$root" >&2
    exit 2
  }
  while IFS= read -r f; do [[ -z "$f" ]] || tests+=("$f"); done <<<"$found"
fi

in_ci=0
[[ "${CI:-}" == true ]] && in_ci=1

results="$(mktemp -d)" || exit 2
trap 'rm -rf -- "$results"' EXIT

run_suites() {
  local index
  for index in "${!tests[@]}"; do
    printf '%s\0%s\0' "$index" "${tests[index]}"
  done | xargs -0 -n 2 -P "$jobs" bash -c '
    if [[ -f "$3" ]]; then
      bash "$3" >"$1/$2.out" 2>&1 </dev/null
      printf "%s\n" "$?" >"$1/$2.rc"
    fi
    printf "%s\n" "$2"
  ' run-suite "$results"
}

total=0 passed=0 failed=0 skipped=0
report_suite() {
  local rel="${tests[$1]#"$root"/}" out rc
  total=$((total + 1))
  if [[ ! -f "${tests[$1]}" ]]; then
    failed=$((failed + 1))
    printf 'FAIL  %s (not found)\n' "$rel"
    return
  fi
  out="$(<"$results/$1.out")"
  rc="$(<"$results/$1.rc")"
  if [[ "$rc" != 0 ]] || grep -q '^FAIL: ' <<<"$out"; then
    failed=$((failed + 1))
    printf 'FAIL  %s\n' "$rel"
    printf '%s\n' "$out" | sed 's/^/      | /'
  elif grep -q '^SKIP: ' <<<"$out" && { [[ $in_ci -eq 1 ]] || ! grep -q '^PASS: ' <<<"$out"; }; then
    skipped=$((skipped + 1))
    printf 'SKIP  %s\n' "$rel"
    grep '^SKIP: ' <<<"$out" | sed 's/^/      | /'
  else
    passed=$((passed + 1))
    printf 'ok    %s\n' "$rel"
    grep '^SKIP: ' <<<"$out" | sed 's/^/      | /'
  fi
}

if [[ ${#tests[@]} -gt 0 ]]; then
  finished=()
  next=0
  while IFS= read -r index; do
    finished[index]=1
    while [[ -n "${finished[next]:-}" ]]; do
      report_suite "$next"
      next=$((next + 1))
    done
  done < <(run_suites)
  while [[ $next -lt ${#tests[@]} ]]; do
    total=$((total + 1)) failed=$((failed + 1))
    printf 'FAIL  %s (did not finish)\n' "${tests[next]#"$root"/}"
    next=$((next + 1))
  done
fi

printf '\n%d files: %d passed, %d failed, %d skipped\n' "$total" "$passed" "$failed" "$skipped"
if [[ $in_ci -eq 1 && $skipped -gt 0 ]]; then
  printf 'FAIL  CI installs every tool, so a skip is a failure. Install the missing tool before this step.\n'
  exit 1
fi
[[ $failed -eq 0 ]]
