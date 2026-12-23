#!/usr/bin/env bash
set -uo pipefail
root="$(git rev-parse --show-toplevel)"
# shellcheck source=harness/shell/lib.sh
source "$root/harness/shell/lib.sh"

command -v gitleaks >/dev/null 2>&1 || skip_suite 'gitleaks not installed'

work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT

show_command="$(sed -n 's/^ *\(gitleaks git .*\)$/\1/p' "$root/components/lefthook/security.yaml")"
assert_contains 'the message holds the command that shows the finding' "$show_command" '--verbose'

app_token='ghs_'"1234567_eyJhbGciOiJSUzI1NiJ9.eyJleHAiOjE3NjAwMDAwMDB9.c2lnbmF0dXJlLXBsYWNlaG9sZGVy"

new_consumer() {
  repo="$work/$1"
  make_repo "$repo"
  remote="$repo/.git/info/lefthook-remotes/standards-main"
  mkdir -p "$remote/.lefthook/pre-commit"
  cp "$root/.gitleaks.toml" "$remote/"
  cp "$root/.lefthook/pre-commit/standards-gitleaks.sh" "$remote/.lefthook/pre-commit/"
  printf 'see %s\n' "$app_token" >"$repo/notes.txt"
  git -C "$repo" add notes.txt
}

run_hook() { (cd "$repo" && sh "$remote/.lefthook/pre-commit/standards-gitleaks.sh") >/dev/null 2>&1; }

assert_message_clears() {
  local label="$1" command="$2" out fingerprint
  run_hook
  assert_exit "$label: the hook blocks the token" 1 "$?"
  out="$(cd "$repo" && bash -c "$command" 2>&1)"
  assert_not_contains "$label: the command redacts the token" "$out" "$app_token"
  fingerprint="$(sed -n 's/^Fingerprint: *//p' <<<"$out")"
  assert_eq "$label: the command shows the fingerprint" 'notes.txt:github-app-installation-token:1' "$fingerprint"
  printf '%s\n' "$fingerprint" >"$repo/.gitleaksignore"
  run_hook
  assert_exit "$label: that fingerprint in .gitleaksignore clears the hook" 0 "$?"
}

new_consumer organization-config
assert_message_clears 'organization config' "$show_command"

new_consumer own-config
cp "$root/.gitleaks.toml" "$repo/"
rm "$remote/.gitleaks.toml"
assert_message_clears 'own config' "${show_command%% --config *}"

[[ $FAILED -eq 0 ]] || exit 1
