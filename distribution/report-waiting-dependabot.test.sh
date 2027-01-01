#!/usr/bin/env bash
set -uo pipefail
root="$(git rev-parse --show-toplevel)"
# shellcheck source=harness/shell/lib.sh
source "$root/harness/shell/lib.sh"

script="$root/distribution/report-waiting-dependabot.sh"
scratch="$(mktemp -d)" || exit 2
trap 'rm -rf "$scratch"' EXIT
mkdir "$scratch/bin"
cat >"$scratch/bin/gh" <<'STUB'
#!/usr/bin/env bash
set -euo pipefail
printf '%s\n' "$*" >>"$MOCK_LOG"
case "$*" in
  *search/issues*) printf '%s' "$MOCK_WAITING" ;;
  *issues/"${MOCK_REFUSED:-none}"/comments*) exit 1 ;;
  *"-X POST"*) ;;
  *issues/8/comments*) echo known ;;
  *pulls/*) echo abc1234 ;;
  *issues/5/comments*) jq -rn --argjson comment "$MOCK_COMMENT" "[\$comment] | ${*: -1}" ;;
  *) ;;
esac
STUB
chmod +x "$scratch/bin/gh"

run() {
  : >"$scratch/log"
  output="$(env PATH="$scratch/bin:$PATH" MOCK_LOG="$scratch/log" REPOSITORIES=one,two APP_SLUG=sync-app "$@" bash "$script" 2>&1)"
  status=$?
  log="$(<"$scratch/log")"
}

run MOCK_WAITING=$'one 7\none 8\nelsewhere 9\n'
assert_eq "the run succeeds" 0 "$status"
assert_contains "an update without the message gets it" "$log" "-X POST repos/melodic-software/one/issues/7/comments"
assert_contains "the message names the pull request to review" "$log" "with the number 7"
assert_not_contains "an update with the message gets no second one" "$log" "-X POST repos/melodic-software/one/issues/8/comments"
assert_not_contains "a repository outside the list is left alone" "$log" "elsewhere"
assert_eq "the public log holds counts only" "Open for more than a day: 1 new, 1 reported before, 0 waiting for quota, 0 failed." "$output"
assert_contains "only the App's own message counts as reported" "$log" '.user.login == "sync-app[bot]" and'
assert_contains "held updates are not searched" "$log" "-label:do-not-merge -label:needs-human"

run MOCK_WAITING=
assert_eq "nothing waiting is no error" "0 Open for more than a day: 0 new, 0 reported before, 0 waiting for quota, 0 failed." "$status $output"

run MOCK_WAITING=$'one 7\n' DRY_RUN=true
assert_not_contains "a dry run posts nothing" "$log" "-X POST"

run MOCK_WAITING=$'one 7\none 6\n' MOCK_REFUSED=7
assert_eq "a refused update fails the run" "1 Open for more than a day: 1 new, 0 reported before, 0 waiting for quota, 1 failed." "$status $output"
assert_contains "the updates after it still get their message" "$log" "-X POST repos/melodic-software/one/issues/6/comments"

verdict() {
  jq -cn --arg login "${2:-melodic-automation-lanes[bot]}" --arg meta "$1" \
    '{user: {login: $login}, body: "<!-- automation-review-pull-request -->\n<!-- automation-review-pull-request:v1 \($meta) -->"}'
}

later="$(date -u -d '2 days' +%Y-%m-%dT%H:%M:%S.000Z)"
earlier="$(date -u -d '1 hour ago' +%Y-%m-%dT%H:%M:%S.000Z)"

run MOCK_WAITING=$'one 5\n' MOCK_COMMENT="$(verdict "sha=abc1234 outcome=waiting code=waiting resets_at=$later")"
assert_eq "a review that waits for a known reset gets no message" "0 Open for more than a day: 0 new, 0 reported before, 1 waiting for quota, 0 failed." "$status $output"
assert_not_contains "nothing is posted while it waits" "$log" "-X POST"

for case in \
  "a wait that is over|sha=abc1234 outcome=waiting code=waiting resets_at=$earlier" \
  "a wait with an unknown end|sha=abc1234 outcome=waiting code=waiting" \
  "a wait for an older commit|sha=def5678 outcome=waiting code=waiting resets_at=$later" \
  "a hold|sha=abc1234 outcome=hold code=waiting resets_at=$later" \
  "another account's comment|sha=abc1234 outcome=waiting code=waiting resets_at=$later|octocat"; do
  IFS='|' read -r label meta login <<<"$case"
  run MOCK_WAITING=$'one 5\n' MOCK_COMMENT="$(verdict "$meta" "$login")"
  assert_eq "$label gets the message" "0 Open for more than a day: 1 new, 0 reported before, 0 waiting for quota, 0 failed." "$status $output"
done

[[ $FAILED -eq 0 ]] || exit 1
