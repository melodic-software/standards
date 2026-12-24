#!/usr/bin/env bash
set -uo pipefail
root="$(git rev-parse --show-toplevel)"
# shellcheck source=harness/shell/lib.sh
source "$root/harness/shell/lib.sh"

script="$root/components/lychee/private-repo-inventory.sh"
work="$(mktemp -d)"
if [[ -z "$work" ]]; then
  printf 'ERROR: could not create a scratch directory\n' >&2
  exit 1
fi
trap 'rm -rf "$work"' EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

write_config() {
  cat >"$1" <<EOF
include_fragments = "full"
exclude = [
  '^https?://localhost',
  # PRIVATE GitHub repos.
  '^https?://github\\.com/melodic-software/($2)(\\.git)?([/#?]|\$)',
  '^https?://raw\\.githubusercontent\\.com/melodic-software/($3)/',
]
EOF
}

config="$work/lychee.toml"
write_config "$config" 'alpha|beta|gamma' 'alpha|beta|gamma'
printf '%s\n' public-one public-two >"$work/public.txt"
printf '%s\n' alpha beta gamma >"$work/private.txt"

out="$(bash "$script" list --config "$config")"
assert_eq 'list prints one inventory entry per line' $'alpha\nbeta\ngamma' "$out"

out="$(bash "$script" check --config "$config" --public-list "$work/public.txt" --private-list "$work/private.txt" 2>&1)"
assert_exit 'check passes when the inventory equals the private set' 0 $?
assert_contains 'check reports agreement' "$out" 'OK:'

out="$(bash "$script" check --config "$config" --public-list "$work/public.txt" 2>&1)"
assert_exit 'check passes on the public half alone' 0 $?
assert_contains 'public-only check names the entries it could not verify' "$out" 'not verifiable'

printf '%s\n' alpha beta gamma delta >"$work/private-plus.txt"
out="$(bash "$script" check --config "$config" --public-list "$work/public.txt" --private-list "$work/private-plus.txt" 2>&1)"
assert_exit 'check fails when a private repo is missing' 1 $?
assert_contains 'the missing repo is named' "$out" 'delta is private but not excluded'
assert_contains 'the regenerated github entry includes it, sorted' "$out" \
  "'^https?://github\\.com/melodic-software/(alpha|beta|delta|gamma)(\\.git)?([/#?]|\$)',"
assert_contains 'the regenerated raw entry includes it, sorted' "$out" \
  "'^https?://raw\\.githubusercontent\\.com/melodic-software/(alpha|beta|delta|gamma)/',"

printf '%s\n' public-one beta >"$work/public-beta.txt"
out="$(bash "$script" check --config "$config" --public-list "$work/public-beta.txt" 2>&1)"
assert_exit 'check fails when an excluded repo is public' 1 $?
assert_contains 'the wrongly excluded repo is named' "$out" 'beta is public but excluded as private'
assert_contains 'the regenerated entry drops it' "$out" '/(alpha|gamma)(\.git)?'

out="$(env 'BASH_FUNC_shopt%%=() { return 1; }' bash "$script" list --config "$config" 2>&1)"
assert_exit 'a Bash without inherit_errexit is refused' 2 $?
assert_contains 'the refusal names the Bash version to install' "$out" 'needs Bash 4.4 or newer'

write_config "$work/unsorted.toml" 'gamma|alpha|beta' 'gamma|alpha|beta'
out="$(bash "$script" check --config "$work/unsorted.toml" --public-list "$work/public.txt" 2>&1)"
assert_exit 'check fails on an unsorted alternation' 1 $?
assert_contains 'the sorted form is shown' "$out" 'should read (alpha|beta|gamma)'

write_config "$work/mismatch.toml" 'alpha|beta|gamma' 'alpha|beta'
out="$(bash "$script" check --config "$work/mismatch.toml" --public-list "$work/public.txt" 2>&1)"
assert_exit 'check fails when the two alternations differ' 1 $?
assert_contains 'the mismatch is described' "$out" 'alternations differ'

write_config "$work/dotted.toml" 'alpha|my\.repo' 'alpha|my\.repo'
printf '%s\n' alpha my.repo >"$work/private-dotted.txt"
out="$(bash "$script" check --config "$work/dotted.toml" --public-list "$work/public.txt" --private-list "$work/private-dotted.txt" 2>&1)"
assert_exit 'a dotted repo name round-trips through regex escaping' 0 $?

out="$(bash "$script" generate --config "$config" --private-list "$work/private-plus.txt")"
assert_contains 'generate prints the github entry' "$out" \
  "'^https?://github\\.com/melodic-software/(alpha|beta|delta|gamma)(\\.git)?([/#?]|\$)',"
assert_contains 'generate prints the raw entry' "$out" \
  "'^https?://raw\\.githubusercontent\\.com/melodic-software/(alpha|beta|delta|gamma)/',"
assert_eq 'generate without --write leaves the config untouched' \
  "$(bash "$script" list --config "$config")" $'alpha\nbeta\ngamma'

chmod 640 "$config"
bash "$script" generate --config "$config" --private-list "$work/private-plus.txt" --write >/dev/null
assert_exit 'generate --write succeeds' 0 $?
assert_eq 'generate --write keeps the file mode of the config' "$config" "$(find "$config" -perm 640)"
assert_eq 'generate --write rewrites both alternations' \
  $'alpha\nbeta\ndelta\ngamma' "$(bash "$script" list --config "$config")"
out="$(bash "$script" check --config "$config" --public-list "$work/public.txt" --private-list "$work/private-plus.txt" 2>&1)"
assert_exit 'the rewritten config passes check' 0 $?
assert_contains 'the untouched entries survive the rewrite' "$(<"$config")" "'^https?://localhost',"
assert_contains 'the comment survives the rewrite' "$(<"$config")" '# PRIVATE GitHub repos.'

: >"$work/empty.txt"
out="$(bash "$script" generate --config "$config" --private-list "$work/empty.txt" 2>&1)"
assert_exit 'generate refuses an empty private set' 2 $?
assert_contains 'the refusal is explicit' "$out" 'refusing to generate an empty inventory'

out="$(bash "$script" check --config "$work/missing.toml" 2>&1)"
assert_exit 'a missing config is a usage error' 2 $?
out="$(bash "$script" frobnicate 2>&1)"
assert_exit 'an unknown command is a usage error' 2 $?

mkdir -p "$work/bin"
cat >"$work/bin/gh" <<'STUB'
#!/usr/bin/env bash
set -euo pipefail
if [[ "${1:-}" != "repo" || "${2:-}" != "list" ]]; then
  printf 'unexpected gh invocation: %s\n' "$*" >&2
  exit 1
fi
shift 2
owner="${1:-}"
shift || true
visibility=''
limit='30'
jq_expr=''
while [[ $# -gt 0 ]]; do
  case "$1" in
    --visibility)
      visibility="${2:?}"
      shift 2
      ;;
    --limit)
      limit="${2:?}"
      shift 2
      ;;
    --jq)
      jq_expr="${2:?}"
      shift 2
      ;;
    --json)
      shift 2
      ;;
    *)
      printf 'unexpected gh repo list flag: %s\n' "$1" >&2
      exit 1
      ;;
  esac
done
if [[ "$visibility" == "${STUB_FAIL_VISIBILITY:-}" ]]; then
  printf 'HTTP 502\n' >&2
  exit 1
fi
if [[ "$owner" == "personal-user" ]]; then
  json='[
    {"name":"public-personal","visibility":"PUBLIC"},
    {"name":"secret-personal","visibility":"PRIVATE"}
  ]'
elif [[ "$owner" == "large-mixed-org" ]]; then
  json="$(jq -cn '[range(0; 1050) | {name: "pub-\(.)", visibility: "PUBLIC"}] + [{"name":"alpha","visibility":"PRIVATE"},{"name":"internal-one","visibility":"INTERNAL"}]')"
elif [[ "$owner" == "truncated-org" ]]; then
  json="$(jq -cn '[range(0; 1000) | {name: "priv-\(.)", visibility: "PRIVATE"}]')"
else
  json='[
    {"name":"public-one","visibility":"PUBLIC"},
    {"name":"alpha","visibility":"PRIVATE"},
    {"name":"internal-one","visibility":"INTERNAL"}
  ]'
fi
if [[ -n "$visibility" ]]; then
  upper="$(printf '%s' "$visibility" | tr '[:lower:]' '[:upper:]')"
  json="$(printf '%s' "$json" | jq --arg v "$upper" '[.[] | select(.visibility == $v)]')"
fi
printf '%s' "$json" | jq --argjson n "$limit" '.[:$n]' | jq -r "$jq_expr"
STUB
chmod +x "$work/bin/gh"

write_config "$work/live.toml" 'alpha|internal-one' 'alpha|internal-one'
out="$(PATH="$work/bin:$PATH" bash "$script" generate --config "$work/live.toml" --org melodic-software 2>&1)"
assert_exit 'live generate via gh repo list succeeds' 0 $?
assert_contains 'live generate includes both private and internal repos' "$out" \
  "'^https?://github\\.com/melodic-software/(alpha|internal-one)(\\.git)?([/#?]|\$)',"
assert_not_contains 'live generate excludes public repos' "$out" 'public-one'

live_before="$(<"$work/live.toml")"
for visibility in private internal; do
  out="$(STUB_FAIL_VISIBILITY="$visibility" PATH="$work/bin:$PATH" \
    bash "$script" generate --config "$work/live.toml" --org melodic-software --write 2>&1)"
  assert_exit "generate stops when the $visibility query fails" 2 $?
  assert_contains "the failed $visibility query is named" "$out" "could not list $visibility repositories"
  assert_eq "a failed $visibility query leaves the config untouched" "$live_before" "$(<"$work/live.toml")"
done

cat >"$work/large-mixed.toml" <<'EOF'
exclude = [
  '^https?://github\.com/large-mixed-org/(alpha|internal-one)(\.git)?([/#?]|$)',
  '^https?://raw\.githubusercontent\.com/large-mixed-org/(alpha|internal-one)/',
]
EOF
out="$(PATH="$work/bin:$PATH" bash "$script" generate --config "$work/large-mixed.toml" --org large-mixed-org 2>&1)"
assert_exit 'live generate preserves private and internal repos when >1000 public repos exist' 0 $?
assert_contains 'large mixed-visibility org keeps both private and internal repos' "$out" \
  "'^https?://github\\.com/large-mixed-org/(alpha|internal-one)(\\.git)?([/#?]|\$)',"

cat >"$work/truncated.toml" <<'EOF'
exclude = [
  '^https?://github\.com/truncated-org/(priv-0)(\.git)?([/#?]|$)',
  '^https?://raw\.githubusercontent\.com/truncated-org/(priv-0)/',
]
EOF
out="$(PATH="$work/bin:$PATH" bash "$script" generate --config "$work/truncated.toml" --org truncated-org 2>&1)"
assert_exit 'live generate refuses a truncated visibility query hitting --limit' 2 $?
assert_contains 'truncation error is explicit' "$out" 'refusing truncated'
assert_not_contains 'a truncated query renders no entries' "$out" '^https?://'

out="$(PATH="$work/bin:$PATH" bash "$script" check --config "$work/live.toml" --org melodic-software 2>&1)"
assert_exit 'live check via gh repo list --visibility public passes for org' 0 $?
assert_contains 'live check reports agreement for org' "$out" 'OK:'

write_config "$work/live-wrong.toml" 'alpha|public-one' 'alpha|public-one'
out="$(PATH="$work/bin:$PATH" bash "$script" check --config "$work/live-wrong.toml" --org melodic-software 2>&1)"
assert_exit 'live check flags a public repo wrongly excluded' 1 $?
assert_contains 'live check names the public repo' "$out" 'public-one is public but excluded as private'

cat >"$work/personal.toml" <<'EOF'
exclude = [
  '^https?://github\.com/personal-user/(secret-personal)(\.git)?([/#?]|$)',
  '^https?://raw\.githubusercontent\.com/personal-user/(secret-personal)/',
]
EOF
out="$(PATH="$work/bin:$PATH" bash "$script" check --config "$work/personal.toml" --org personal-user 2>&1)"
assert_exit 'live check via gh repo list --visibility public works for personal accounts' 0 $?
assert_contains 'live check reports agreement for personal account' "$out" 'OK:'

[[ $FAILED -eq 0 ]] || exit 1
