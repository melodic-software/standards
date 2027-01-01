#!/usr/bin/env bash
set -uo pipefail
root="$(git rev-parse --show-toplevel)"
# shellcheck source=harness/shell/lib.sh
source "$root/harness/shell/lib.sh"
# shellcheck source=components/lefthook/lib/real-tool.sh
source "$root/components/lefthook/lib/real-tool.sh"
# shellcheck source=components/lefthook/lib/check-defaults-fixture.sh
source "$root/components/lefthook/lib/check-defaults-fixture.sh"

work="$(mktemp -d)" || exit 2
trap 'rm -rf -- "$work"' EXIT
repo="$work/repo"
make_repo "$repo"
printf 'one\n' >"$repo/notes.md"
git -C "$repo" add notes.md
git -C "$repo" commit -q -m seed
base="$(git -C "$repo" rev-parse HEAD)"
printf 'two\n' >>"$repo/notes.md"
git -C "$repo" add notes.md
git -C "$repo" commit -q -m change
tip="$(git -C "$repo" rev-parse HEAD)"
printf 'three\n' >>"$repo/notes.md"
git -C "$repo" add notes.md

broken="$work/broken"
mkdir "$broken"
printf '#!%s\ncase " $* " in *"$FAIL_ON"*) echo "fatal: planted" >&2; exit 128 ;; esac\nexec %q "$@"\n' \
  "$BASH" "$(real_tool::path git)" >"$broken/git"
chmod +x "$broken/git"

lib="$root/components/lefthook/lib/check-lib.sh"
call_lib() {
  local event="$1"
  shift
  (cd "$repo" && PATH="$broken:$PATH" lib="$lib" "$BASH" -c '
    . "$lib"
    checks_init $1 || exit 3
    "${@:2}"
  ' check "$event" "$@" 2>&1 <<<"refs/heads/x $tip refs/heads/x $base")
}
assert_stops() {
  local name="$1" fail_on="$2" named="$3" out rc
  shift 3
  out="$(FAIL_ON='no such call' "$@")"
  rc=$?
  assert_exit "$name: passes with a working git" 0 "$rc"
  out="$(FAIL_ON="$fail_on" "$@")"
  rc=$?
  assert_nonzero "$name: a failing git fails the check" "$rc"
  assert_contains "$name: the failure is named" "$out" "$named"
}

assert_stops 'type of a staged file' ' ls-files -s -z ' 'git exited 128 while reading the type of a staged file' \
  call_lib pre-commit checks_regular_file notes.md
assert_stops 'type of a pushed file' ' ls-tree -z ' 'git exited 128 while reading the type of a pushed file' \
  call_lib pre-push checks_regular_file notes.md
assert_stops 'untracked files' ' ls-files --others ' 'git exited 128 while listing the untracked files' \
  call_lib 'pre-commit --worktree' checks_changed_lines
assert_stops 'changed config files' ' diff --name-only --no-color -z ' 'git exited 128 while listing the changed config files' \
  call_lib pre-commit checks_refuse_config_drift .editorconfig -- notes.md

scan_content() {
  (cd "$repo" && PATH="$broken:$PATH" "$BASH" "$root/components/lefthook/guardrails/pre-commit-content.sh" "$@" 2>&1)
}
if command -v gitleaks >/dev/null 2>&1; then
  assert_stops 'content scan exemptions' ' cat-file --batch=' 'git exited 128 while reading the exemptions of the default branch' \
    scan_content
  assert_stops 'content scan sizes' ' cat-file --batch-check=' 'git exited 128 while reading the sizes of the changed files' \
    scan_content
  assert_stops 'content scan of untracked files' ' ls-files --others ' 'git exited 128 while listing the untracked files' \
    scan_content --worktree
  head -c 1200000 /dev/zero | tr '\0' 'a' | fold -w 99 >"$repo/large.txt"
  git -C "$repo" add large.txt
  git -C "$repo" commit -q -m large
  printf 'end\n' >>"$repo/large.txt"
  git -C "$repo" add large.txt
  assert_stops 'content scan of a large file' ' cat-file blob ' 'git exited 128 while reading a large file' scan_content
else
  echo "SKIP: gitleaks not installed" >&2
fi

lint_in_ci() {
  (cd "$repo" && PATH="$broken:$PATH" "$BASH" "$root/components/lefthook/comment-lint/comment-lint-ci.sh" --level "$tip" "$base" 2>&1)
}
assert_stops 'comment lint in CI' ' rev-parse --local-env-vars ' 'git could not list its local environment variables' \
  lint_in_ci

printf '#!%s\nexit 0\n' "$BASH" >"$broken/gh-preflight"
chmod +x "$broken/gh-preflight"
git -C "$repo" commit -q -m clean
push() {
  (cd "$repo" && PATH="$broken:$PATH" "$BASH" "$root/components/lefthook/lib/pre-push-preflight.sh" origin 2>&1 \
    <<<"refs/heads/x $tip refs/heads/x $base")
}
assert_stops 'pre-push preflight' ' rev-parse --local-env-vars ' 'git exited 128 while listing its local environment variables' \
  push

[[ $FAILED -eq 0 ]] || exit 1
