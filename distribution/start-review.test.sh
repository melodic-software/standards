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
  *runs?*head_sha=abc1234\&status=success*) jq -rn --argjson runs "$MOCK_RUNS" "{workflow_runs: \$runs} | ${*: -1}" ;;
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

run MOCK_RUNS='[{"id": 42}]' MOCK_JOBS="$jobs"
assert_eq "a passed run is found" 0 "$status"
assert_contains "only its last job starts again" "$log" "-X POST repos/melodic-software/one/actions/jobs/2/rerun"

run MOCK_RUNS='[]' MOCK_JOBS="$jobs"
assert_eq "no passed run is an error" 1 "$status"
assert_contains "the error says what is missing" "$output" "no passed run of PR Require Checks"
assert_not_contains "nothing starts without a passed run" "$log" "-X POST"

run MOCK_RUNS='[{"id": 42}]' MOCK_JOBS='[{"id": 1, "name": "CI / Check"}]'
assert_eq "a run without that job is an error" 1 "$status"
assert_not_contains "nothing starts without that job" "$log" "-X POST"

[[ $FAILED -eq 0 ]] || exit 1
