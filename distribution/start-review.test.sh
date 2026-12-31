#!/usr/bin/env bash
set -uo pipefail
root="$(git rev-parse --show-toplevel)"
# shellcheck source=harness/shell/lib.sh
source "$root/harness/shell/lib.sh"

scratch="$(mktemp -d)" || exit 2
trap 'rm -rf "$scratch"' EXIT
mkdir "$scratch/bin"
cat >"$scratch/bin/gh" <<'STUB'
#!/usr/bin/env bash
set -euo pipefail
printf '%s\n' "$*" >>"$MOCK_LOG"
case "$*" in
  *pulls/7*) jq -rn '{head: {sha: "abc1234"}} | .head.sha' ;;
  *runs?*head_sha=abc1234\&per_page=1*) jq -rn --argjson runs "$MOCK_RUNS" "{workflow_runs: \$runs} | ${*: -1}" ;;
  *runs/42/jobs*) jq -rn --argjson jobs "$MOCK_JOBS" "{jobs: \$jobs} | ${*: -1}" ;;
  *"-X POST"*) ;;
  *) exit 9 ;;
esac
STUB
chmod +x "$scratch/bin/gh"

run() {
  : >"$scratch/log"
  output="$(env PATH="$scratch/bin:$PATH" MOCK_LOG="$scratch/log" REPOSITORY=one NUMBER=7 "$@" bash "$root/distribution/start-review.sh" 2>&1)"
  status=$?
  log="$(<"$scratch/log")"
}
jobs='[{"id": 1, "name": "CI / Check"}, {"id": 2, "name": "CI Status"}]'

passed='[{"id": 42, "status": "completed", "conclusion": "success"}]'

for input in REPOSITORY= 'REPOSITORY=,' REPOSITORY=' ' REPOSITORY=.. REPOSITORY=one,two REPOSITORY=$'one\ntwo' REPOSITORY=owner/one NUMBER= NUMBER=0 NUMBER=7/files; do
  run "$input" MOCK_RUNS="$passed" MOCK_JOBS="$jobs"
  assert_eq "invalid input '$input' is refused" 1 "$status"
  assert_eq "invalid input '$input' asks GitHub nothing" "" "$log"
done

run MOCK_RUNS="$passed" MOCK_JOBS="$jobs"
assert_eq "a passed run is found" 0 "$status"
assert_contains "only its last job starts again" "$log" "-X POST repos/melodic-software/one/actions/jobs/2/rerun"

for newest in '' '{"id": 43, "status": "completed", "conclusion": "failure"}' '{"id": 43, "status": "in_progress", "conclusion": null}'; do
  run MOCK_RUNS="[$newest]" MOCK_JOBS="$jobs"
  assert_eq "newest run '$newest' is an error" 1 "$status"
  assert_contains "the error says what is missing after '$newest'" "$output" "has not passed"
  assert_not_contains "nothing starts after '$newest'" "$log" "-X POST"
done

run NUMBER=8 MOCK_RUNS="$passed" MOCK_JOBS="$jobs"
assert_eq "a pull request that cannot be read is an error" 1 "$status"
assert_contains "the error names the limit of the token" "$output" "works for public repositories"
assert_not_contains "nothing starts without the pull request" "$log" "-X POST"

run MOCK_RUNS="$passed" MOCK_JOBS='[{"id": 1, "name": "CI / Check"}]'
assert_eq "a run without that job is an error" 1 "$status"
assert_not_contains "nothing starts without that job" "$log" "-X POST"

output="$(REPOSITORY=one NUMBER=7 bash "$root/distribution/start-review.sh" check 2>&1)"
assert_eq "the check alone accepts valid input without GitHub" "0 " "$? $output"

[[ $FAILED -eq 0 ]] || exit 1
