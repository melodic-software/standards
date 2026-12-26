#!/usr/bin/env bash
set -uo pipefail
root="$(git rev-parse --show-toplevel)"
# shellcheck source=harness/shell/lib.sh
source "$root/harness/shell/lib.sh"

work="$(mktemp -d)" || exit 2
trap 'rm -rf "$work"' EXIT
export GIT_CONFIG_GLOBAL="$work/gitconfig" GIT_CONFIG_NOSYSTEM=1

script="$root/components/lefthook/lib/pre-push-preflight.sh"
repo="$work/repo"
make_repo "$repo"
mkdir -p "$repo/.github/workflows"
printf 'name: Base\non: push\n' >"$repo/.github/workflows/base.yml"
git -C "$repo" add -A
git -C "$repo" commit -q -m 'base commit'
base_sha="$(git -C "$repo" rev-parse HEAD)"

printf 'name: Clean\non: push\n' >"$repo/.github/workflows/clean.yml"
git -C "$repo" add -A
git -C "$repo" commit -q -m 'add clean workflow'
clean_sha="$(git -C "$repo" rev-parse HEAD)"

fake_bin="$work/fake-bin"
mkdir -p "$fake_bin"
log_file="$work/gh-calls.log"
cat >"$fake_bin/gh" <<EOF
#!/usr/bin/env bash
if [[ "\${1:-}" == "preflight" && "\${2:-}" == "--help" ]]; then
  exit "\${FAKE_GH_PREFLIGHT_HELP_RC:-0}"
fi
printf 'cwd=%s head=%s args=%s\n' "\$PWD" "\$(git rev-parse HEAD)" "\$*" >>"$log_file"
if [[ "\${FAKE_GH_PREFLIGHT_RC:-0}" != "0" ]]; then
  printf '[error] (runner-roles) banned runner label\n' >&2
fi
exit "\${FAKE_GH_PREFLIGHT_RC:-0}"
EOF
chmod +x "$fake_bin/gh"

out="$(cd "$repo" && printf 'refs/heads/feat %s refs/heads/feat %s\n' "$clean_sha" "$base_sha" | PATH="$fake_bin:$PATH" sh "$script" origin 2>&1)"
rc=$?
assert_exit 'clean workflow change passes pre-push-preflight' 0 "$rc"
assert_contains 'clean HEAD push invokes gh preflight check --changed --profile=fast with --base' \
  "$(cat "$log_file")" "cwd=$repo head=$clean_sha args=preflight check --changed --profile=fast --base $base_sha"

: >"$log_file"
out="$(cd "$repo" && printf 'refs/heads/feat %s refs/heads/feat %s\n' "$clean_sha" "$base_sha" | PATH="$fake_bin:$PATH" FAKE_GH_PREFLIGHT_RC=1 sh "$script" origin 2>&1)"
rc=$?
assert_exit 'preflight finding blocks push' 1 "$rc"
assert_contains 'blocking output includes preflight diagnostic' "$out" '(runner-roles)'

: >"$log_file"
printf 'dirty unstaged\n' >"$repo/dirty.txt"
out="$(cd "$repo" && printf 'refs/heads/feat %s refs/heads/feat %s\n' "$clean_sha" "$base_sha" | PATH="$fake_bin:$PATH" sh "$script" origin 2>&1)"
rc=$?
assert_exit 'dirty working tree isolates pushed tip in detached worktree' 0 "$rc"
assert_contains 'dirty working tree evaluates pushed commit SHA' "$(cat "$log_file")" "head=$clean_sha"
assert_not_contains 'dirty working tree does not run in dirty checkout' "$(cat "$log_file")" "cwd=$repo "
rm -f "$repo/dirty.txt"

: >"$log_file"
out="$(cd "$repo" && printf 'refs/heads/feat %s refs/heads/feat %s\n' "$clean_sha" "$clean_sha" | PATH="$fake_bin:$PATH" sh "$script" origin 2>&1)"
rc=$?
assert_exit 'empty push range exits 0' 0 "$rc"
assert_eq 'empty push range invokes no gh preflight command' '' "$(cat "$log_file")"

: >"$log_file"
out="$(cd "$repo" && printf 'refs/heads/feat %s refs/heads/feat %s\n' "$clean_sha" "$base_sha" | PATH="$fake_bin:$PATH" FAKE_GH_PREFLIGHT_HELP_RC=1 sh "$script" origin 2>&1)"
rc=$?
assert_exit 'missing gh-preflight extension skips gracefully' 0 "$rc"
assert_contains 'graceful skip prints install hint' "$out" 'gh extension install melodic-software/gh-preflight'

[[ $FAILED -eq 0 ]] || exit 1
