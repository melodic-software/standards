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
  *issues/8/comments*) echo 99 ;;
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
assert_eq "the public log holds counts only" "Open for more than a day: 1 new, 1 reported before, 0 failed." "$output"
assert_contains "only the App's own message counts as reported" "$log" '.user.login == "sync-app[bot]" and'
assert_contains "held updates are not searched" "$log" "-label:do-not-merge -label:needs-human"

run MOCK_WAITING=
assert_eq "nothing waiting is no error" "0 Open for more than a day: 0 new, 0 reported before, 0 failed." "$status $output"

run MOCK_WAITING=$'one 7\n' DRY_RUN=true
assert_not_contains "a dry run posts nothing" "$log" "-X POST"

run MOCK_WAITING=$'one 7\none 6\n' MOCK_REFUSED=7
assert_eq "a refused update fails the run" "1 Open for more than a day: 1 new, 0 reported before, 1 failed." "$status $output"
assert_contains "the updates after it still get their message" "$log" "-X POST repos/melodic-software/one/issues/6/comments"

[[ $FAILED -eq 0 ]] || exit 1
