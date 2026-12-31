#!/usr/bin/env bash
set -uo pipefail
root="$(git rev-parse --show-toplevel)"
# shellcheck source=harness/shell/lib.sh
source "$root/harness/shell/lib.sh"
work="$(mktemp -d)" || exit 2
trap 'rm -rf "$work"' EXIT

with_settings="$root/harness/shell/with-test-git-settings.sh"
bash "$root/harness/shell/write-unusable-git-settings.sh" "$work/user"
git init -q "$work/repo"
commit=(git -C "$work/repo" -c user.name=t -c user.email=t@example.invalid commit -q --allow-empty -m x)

out="$(GIT_CONFIG_GLOBAL="$work/user" "${commit[@]}" 2>&1)"
assert_exit "a test that reaches the user's Git settings cannot commit" 128 "$?"
assert_contains 'the failure names the commit' "$out" 'failed to write commit object'

GIT_CONFIG_GLOBAL="$work/user" bash "$with_settings" "${commit[@]}"
assert_exit 'a command started with the test settings commits' 0 "$?"

cat >"$work/suite.sh" <<'SUITE'
source "$1"
shift
"$@"
SUITE
GIT_CONFIG_GLOBAL="$work/user" bash "$work/suite.sh" "$root/harness/shell/lib.sh" "${commit[@]}"
assert_exit 'a suite that sources the shell library commits' 0 "$?"

cat >"$work/print.mjs" <<'PRINT'
console.log(process.env.GIT_CONFIG_GLOBAL, process.env.GIT_CONFIG_NOSYSTEM);
PRINT
assert_eq 'shell and JavaScript tests get the same settings' "$(bash "$with_settings" node "$work/print.mjs")" \
  "$(cd "$root" && node --test --config-file=harness/node-test.config.json "$work/print.mjs" | grep '^/dev/null')"

bash "$with_settings" bash -c 'exit 7'
assert_exit 'a failing command keeps its exit code' 7 "$?"

[[ $FAILED -eq 0 ]] || exit 1
