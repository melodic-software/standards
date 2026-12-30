#!/usr/bin/env bash
set -uo pipefail
root="$(git rev-parse --show-toplevel)"
# shellcheck source=harness/shell/lib.sh
source "$root/harness/shell/lib.sh"

command -v gitleaks >/dev/null 2>&1 || skip_suite 'gitleaks not installed'

work="$(mktemp -d)" || exit 2
trap 'rm -rf "$work"' EXIT

app_token='ghs_'"1234567_eyJhbGciOiJSUzI1NiJ9.eyJleHAiOjE3NjAwMDAwMDB9.c2lnbmF0dXJlLXBsYWNlaG9sZGVy"

new_consumer() {
  repo="$work/$1"
  make_repo "$repo"
  remote="$repo/.git/info/lefthook-remotes/standards-main"
  mkdir -p "$remote/.lefthook/pre-commit"
  mkdir -p "$remote/components/gitleaks"
  cp "$root/.gitleaks.toml" "$remote/"
  cp "$root/components/gitleaks/findings.tmpl" "$remote/components/gitleaks/"
  cp "$root/.lefthook/pre-commit/standards-gitleaks.sh" "$remote/.lefthook/pre-commit/"
  mkdir -p "$remote/components/lefthook/lib"
  cp "$root"/components/lefthook/lib/{shared-hook,missing-tool}.sh "$remote/components/lefthook/lib/"
  printf 'see %s\n' "$app_token" >"$repo/notes.txt"
  git -C "$repo" add notes.txt
}

run_hook() { (cd "$repo" && sh "$remote/.lefthook/pre-commit/standards-gitleaks.sh" 2>&1); }

assert_report_clears() {
  local label="$1" out fingerprint
  out="$(run_hook)"
  assert_exit "$label: the hook blocks the token" 1 "$?"
  assert_contains "$label: the hook says what to do" "$out" 'Fix: delete the secret, and rotate it'
  assert_not_contains "$label: the hook redacts the token" "$out" "$app_token"
  fingerprint="$(sed -n 's/^notes\.txt:1: github-app-installation-token, fingerprint //p' <<<"$out")"
  assert_eq "$label: the hook shows the fingerprint" 'notes.txt:github-app-installation-token:1' "$fingerprint"
  printf '%s\n' "$fingerprint" >"$repo/.gitleaksignore"
  run_hook >/dev/null
  assert_exit "$label: that fingerprint in .gitleaksignore clears the hook" 0 "$?"
}

new_consumer organization-config
assert_report_clears 'organization config'

new_consumer own-config
cp "$root/.gitleaks.toml" "$repo/"
rm "$remote/.gitleaks.toml"
assert_report_clears 'own config'

new_consumer two-secrets-on-one-line
aws_key='AKIA''QYLPMN5HHHFPZAM2'
printf '"%s","%s"\n' "$aws_key" "$app_token" >"$repo/notes.txt"
git -C "$repo" add notes.txt
out="$(run_hook)"
assert_exit 'two secrets on one line: the hook blocks them' 1 "$?"
assert_contains 'two secrets on one line: the hook reports the first' "$out" 'notes.txt:1: aws-access-token,'
assert_contains 'two secrets on one line: the hook reports the second' "$out" 'notes.txt:1: github-app-installation-token,'
assert_not_contains 'two secrets on one line: no report shows a part of the first' "$out" "${aws_key:4:8}"
assert_not_contains 'two secrets on one line: no report shows a part of the second' "$out" "${app_token##*.}"

make_repo "$work/stated-exceptions"
repo="$work/stated-exceptions"
remote="$repo/.git/info/lefthook-remotes/standards-main"
printf '{ "checks": {} }\n' >"$repo/automation.json"
git -C "$repo" add automation.json
git -C "$repo" -c core.hooksPath= commit -qm base
mkdir -p "${remote%/*}"
ln -s "$root" "$remote"
printf 'token: %s\n' "$app_token" >"$repo/notes.yaml"
git -C "$repo" add notes.yaml
message="$(run_hook)"
fingerprint="$(sed -n 's/^notes\.yaml:1: github-app-installation-token, fingerprint //p' <<<"$message")"
pragma="$(sed -n 's/.* put "\([^"]*\)" in a comment on that line.*/\1/p' <<<"$message")"
ignore_comment="$(sed -n 's/.* \.gitleaksignore with "\([^"]*\)" directly above it.*/\1/p' <<<"$message")"
ignore_comment="${ignore_comment/<link to the evidence>/https://example.com/sample}"

assert_exception_clears_both_hooks() {
  local out
  git -C "$repo" add -A
  run_hook >/dev/null
  assert_exit "$1 clears the secret scan" 0 "$?"
  out="$(cd "$repo" && sh "$remote/.lefthook/pre-commit/standards-policy-ratchets.sh" 2>&1)"
  assert_eq "$1 passes the policy ratchets" 'exit 0' "exit $?$([[ "$out" != *'[error]'* ]] || printf '%s' "$out")"
}
printf 'token: %s # %s\n' "$app_token" "${pragma/<why>/a sample value}" >"$repo/notes.yaml"
assert_exception_clears_both_hooks 'the comment that the message states'
printf 'token: %s\n' "$app_token" >"$repo/notes.yaml"
printf '%s\n%s\n' "${ignore_comment/<why>/a sample value}" "$fingerprint" >"$repo/.gitleaksignore"
assert_exception_clears_both_hooks 'the .gitleaksignore entry that the message states'

new_consumer broken-config
printf 'title = [\n' >"$repo/.gitleaks.toml"
out="$(run_hook)"
assert_exit 'broken config: the hook fails' 1 "$?"
assert_contains 'broken config: the hook says that the scan did not finish' "$out" 'gitleaks did not finish the scan'
assert_not_contains 'broken config: the hook reports no secret' "$out" 'possible secret'

[[ $FAILED -eq 0 ]] || exit 1
