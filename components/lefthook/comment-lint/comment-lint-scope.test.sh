#!/usr/bin/env bash
set -uo pipefail
unset GIT_DIR GIT_WORK_TREE GIT_INDEX_FILE GIT_CONFIG CLAUDECODE AI_AGENT STANDARDS_DIR
export GIT_CONFIG_GLOBAL="${GIT_CONFIG_GLOBAL:-/dev/null}" GIT_CONFIG_NOSYSTEM=1

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SUT="$HERE/comment-lint-ci.sh"
SETTINGS="$HERE/comment-settings.sh"
TEAM=docs/conventions/comment-policy.yaml
ORG=docs/conventions/comment-policy.org.yaml
OLD='^src/old.py:1: comment outside the necessary posture'
HINT='^comment-lint-ci: comment_lint_scope is repo, .* run: bash .*/comment-lint-ci.sh.* --all$'

TMP="$(mktemp -d)" || exit 2
trap 'rm -rf "$TMP"' EXIT

if ! python3 -c 'import pygments' 2>/dev/null; then
  echo "FAIL - python3 on PATH cannot import pygments, which the comment lint needs" >&2
  exit 1
fi

fails=0
check() {
  if [[ "$3" == "$2" ]]; then
    printf 'ok   - %s\n' "$1"
  else
    printf 'FAIL - %s\n  want: %q\n  got:  %q\n' "$1" "$2" "$3" >&2
    fails=$((fails + 1))
  fi
}

commit_all() {
  git -C "$1" add -A
  git -C "$1" -c user.name=t -c user.email=t@example.invalid commit -q --no-verify -m "$2"
}

policy() {
  printf 'comment_posture: necessary\ncomment_lint: %s\n' "$1"
  [[ -z "${2:-}" ]] || printf 'comment_lint_scope: %s\n' "$2"
}

planted() { printf 'x = 1  %s restates the assignment\n' '#'; }

repo_with_old_comment() {
  repo="$TMP/$1"
  git init -q -b main "$repo"
  mkdir -p "$repo/docs/conventions" "$repo/src"
  policy "$2" "${3:-}" >"$repo/$TEAM"
  planted >"$repo/src/old.py"
  commit_all "$repo" 'an old comment on main'
  git -C "$repo" checkout -q -b feature
  printf 'y = 2\n' >"$repo/src/new.py"
  commit_all "$repo" 'a change without comments'
}

run() {
  out="$(cd "$repo" && bash "$SUT" "$@" 2>&1)"
  rc=$?
}
count() { grep -c -- "$1" <<<"$out"; }

repo_with_old_comment unset block
run feature main
check 'without the setting, an old comment on main is not found' '0 0' "$rc $(count "$OLD")"
run --all
check '--all finds the old comment without the setting' '1 1 0' "$rc $(count "$OLD") $(count "$HINT")"
run --all main
check '--all judges the commit it is given' '1 1' "$rc $(count "$OLD")"
run --all no-such-commit
check '--all refuses a revision that names no commit' '2' "$rc"
run --all feature main
check '--all takes one commit' '2' "$rc"

repo_with_old_comment diff block diff
run feature main
check 'under diff, an old comment on main is not found' '0 0' "$rc $(count "$OLD")"
run --all
check '--all finds the old comment under diff' '1 1' "$rc $(count "$OLD")"

repo_with_old_comment whole block repo
before="$(git -C "$repo" symbolic-ref HEAD) $(git -C "$repo" for-each-ref) $(git -C "$repo" write-tree)"
run feature main
check 'under repo, an old comment on main fails the change and the message names one command' '1 1 1' \
  "$rc $(count "$OLD") $(count "$HINT")"
check 'the run leaves the refs, the branch, the index and the worktrees of the clone' "$before 1" \
  "$(git -C "$repo" symbolic-ref HEAD) $(git -C "$repo" for-each-ref) $(git -C "$repo" write-tree) $(git -C "$repo" worktree list | wc -l | tr -d ' ')"
listed="$(sed -n 's/.* and run: //p' <<<"$out")"
listed_out="$(cd "$repo/src" && STANDARDS_DIR="${HERE%/components/lefthook/comment-lint}" bash -c "$listed" 2>&1)"
check 'the command in the message lists the old comment' '1 1' "$? $(grep -c -- "$OLD" <<<"$listed_out")"
run --level feature main
check '--level still prints the level only' '0 block' "$rc $out"
mkdir "$TMP/bin"
printf '#!/bin/sh\nexit 9\n' >"$TMP/bin/python3"
chmod +x "$TMP/bin/python3"
PATH="$TMP/bin:$PATH" run feature main
check 'under repo, a failure of the tool exits 2 without the message' '2 0' "$rc $(count "$HINT")"

policy block diff >"$repo/$TEAM"
printf 'comment_lint_exclude:\n  - "src/old.py"\n' >>"$repo/$TEAM"
commit_all "$repo" 'the branch switches the setting off and excludes the file'
run feature main
check 'a branch that switches the setting off is judged with the setting of its base' '1 1' "$rc $(count "$OLD")"

git -C "$repo" checkout -q -b cleared main
printf 'x = 1\n' >"$repo/src/old.py"
commit_all "$repo" 'the old comment is gone'
run cleared main
check 'under repo, a change that clears the last comment passes' '0 0' "$rc $(count "$HINT")"

repo_with_old_comment on block
policy block repo >"$repo/$TEAM"
commit_all "$repo" 'the branch switches the setting on'
run feature main
check 'a branch that switches the setting on is judged with the setting of its base' '0 0' "$rc $(count "$OLD")"

repo_with_old_comment report report repo
run feature main
check 'under report, an old comment is listed and passes' '0 1' "$rc $(count "$OLD")"

repo_with_old_comment off off
run --all
check '--all says that a repository with the lint off was not judged' '0 1' \
  "$rc $(count '^comment-lint-ci: comment_lint is off at HEAD, so no comment was judged$')"

repo_with_old_comment skips block
{
  policy block repo
  printf 'comment_lint_exclude:\n  - "vendor/**"\ncomment_lint_allow:\n  - "^# marker:"\n'
} >"$repo/$TEAM"
mkdir "$repo/vendor"
planted >"$repo/vendor/lib.py"
{
  printf '# @generated\n'
  planted
} >"$repo/src/made.py"
printf '# marker: a tool reads this\nz = 3\n' >"$repo/src/allowed.py"
commit_all "$repo" 'an excluded file, a generated file and an allowed shape'
git -C "$repo" branch -f main feature
printf 'y = 4\n' >"$repo/src/new.py"
commit_all "$repo" 'a change without comments'
for arguments in 'feature main' '--all'; do
  read -ra words <<<"$arguments"
  run "${words[@]}"
  check "$arguments reports the old comment, and no excluded file, generated file or allowed shape" \
    '1 src/old.py:1 1 1' \
    "$rc $(grep -oE '^[^ ]+:[0-9]+: ' <<<"$out" | sed 's/: $//' | paste -sd ' ' -) $(count 'skipped vendor/lib.py (comment_lint_exclude') $(count 'skipped src/made.py (a generated')"
done

repo_with_old_comment invalid block repository
run --all
check '--all lists under a scope that is not valid' '1 1' "$rc $(count "$OLD")"
run --level feature main
check '--level reads the level under a scope that is not valid' '0 block' "$rc $out"
run feature main
check 'a change that holds a scope that is not valid exits 2 and names the values' '2 1' \
  "$rc $(count "^comment-lint-ci: comment_lint_scope is not diff or repo in $TEAM: repository, ")"

scope_line() { bash "$SETTINGS" "$repo" 2>/dev/null | grep '^comment_lint_scope'; }
repo_with_old_comment automation block
printf '{"conventions":{"commentPolicy":{"lintScope":"repo"}}}\n' >"$repo/automation.json"
check 'automation.json sets the scope' $'comment_lint_scope\trepo\tautomation.json' "$(scope_line)"
commit_all "$repo" 'the scope in automation.json'
git -C "$repo" branch -f main feature
printf '{}\n' >"$repo/automation.json"
commit_all "$repo" 'the branch removes the scope'
run feature main
check 'a scope in automation.json of the base finds the old comment' '1 1' "$rc $(count "$OLD")"

repo_with_old_comment organization block diff
policy block repo >"$repo/$ORG"
check 'a team file cannot loosen the scope of the organization' $'comment_lint_scope\trepo\t'"$ORG" "$(scope_line)"

repo_with_old_comment unparsed block
printf 'comment_lint: block\nother: {a: 1}\n' >"$repo/$ORG"
check 'a file that does not parse and does not name the scope adds no line' '' "$(scope_line)"

if ((fails > 0)); then
  printf '%d check(s) failed\n' "$fails" >&2
  exit 1
fi
echo "all checks passed"
