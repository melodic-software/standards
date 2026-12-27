#!/usr/bin/env bash
set -uo pipefail
unset GIT_DIR GIT_WORK_TREE GIT_CONFIG

# shellcheck source=worktree-reap-test-fixtures.sh
source "$(dirname "${BASH_SOURCE[0]}")/worktree-reap-test-fixtures.sh"

IFS=$'\t' read -r REPO_D2A _ORIGIN_D2A < <(mkrepo_with_origin) || exit 2
IFS=$'\t' read -r REPO_D2B _ORIGIN_D2B < <(mkrepo_with_origin) || exit 2
IFS=$'\t' read -r REPO_D2OUT _ORIGIN_D2OUT < <(mkrepo_with_origin) || exit 2
ROOT_D2="$TEST_TMPDIR/root-depth2"
OUTSIDE_D2="$TEST_TMPDIR/outside-depth2"
mkdir -p "$ROOT_D2/repo-a" "$ROOT_D2/repo-b" "$ROOT_D2/.hidden-repo" "$ROOT_D2/repo-sym" "$OUTSIDE_D2/ext-a"
git -C "$REPO_D2A" config worktree.useRelativePaths true
aged_wt "$REPO_D2A" "$ROOT_D2/repo-a/wt-nested" feat/d2-nested
aged_wt "$REPO_D2A" "$ROOT_D2/.hidden-repo/wt-hidden" feat/d2-hidden
aged_wt "$REPO_D2B" "$ROOT_D2/repo-b/wt-landed" feat/d2-landed
aged_wt "$REPO_D2B" "$ROOT_D2/repo-b/wt-stranded" feat/d2-stranded d2s
aged_wt "$REPO_D2OUT" "$OUTSIDE_D2/ext-a/wt-ext" feat/d2-ext
ln -s "$OUTSIDE_D2/ext-a" "$ROOT_D2/link-dir"
ln -s "$OUTSIDE_D2/ext-a/wt-ext" "$ROOT_D2/repo-sym/link-wt"

RUN_D2_DRY="$(run_reap --root "$ROOT_D2" --dry-run)"
assert_eq "depth-2: discovers nested worktree with relative .git pointer when no depth-1 worktree exists" \
  "remove landed would-remove" "$(row "$RUN_D2_DRY" /repo-a/wt-nested)"
assert_eq "depth-2: discovers nested worktree under hidden container directory" \
  "remove landed would-remove" "$(row "$RUN_D2_DRY" /.hidden-repo/wt-hidden)"
assert_eq "depth-2: discovers nested sibling worktrees under second repo" \
  "remove landed would-remove|review stranded kept" \
  "$(row "$RUN_D2_DRY" /repo-b/wt-landed)|$(row "$RUN_D2_DRY" /repo-b/wt-stranded)"
assert_eq "depth-2: does not traverse symlinked directories to discover outside repos" "4" "$(wt_lines "$RUN_D2_DRY")"

RUN_D2_LIVE="$(run_reap --root "$ROOT_D2")"
assert_eq "depth-2: live reap removes nested worktree" "remove landed removed" "$(row "$RUN_D2_LIVE" /repo-a/wt-nested)"
assert_dir_absent "depth-2: empty nested parent repo-a is swept after last worktree removal" "$ROOT_D2/repo-a"
assert_dir_absent "depth-2: empty hidden parent is swept after last worktree removal" "$ROOT_D2/.hidden-repo"
assert_dir_exists "depth-2: parent repo-b remains while sibling worktree stays" "$ROOT_D2/repo-b"
assert_dir_exists "depth-2: stranded sibling remains" "$ROOT_D2/repo-b/wt-stranded"
assert_dir_exists "depth-2: worktree root itself is never swept" "$ROOT_D2"
assert_dir_exists "depth-2: symlinked outside worktree stays untouched" "$OUTSIDE_D2/ext-a/wt-ext"

IFS=$'\t' read -r REPO_SQ ORIGIN_SQ < <(mkrepo_with_origin) || exit 2
ROOT_SQ="$TEST_TMPDIR/root-squash"
mkdir -p "$ROOT_SQ"
git -C "$REPO_SQ" worktree add -q -b feat/squash-landed "$ROOT_SQ/wt-squash" origin/main >/dev/null 2>&1
commit_at "$ROOT_SQ/wt-squash" "sq1.txt" "part1" "sq part 1" "$((NOW_TS - 3 * 3600))"
commit_at "$ROOT_SQ/wt-squash" "sq2.txt" "part2" "sq part 2" "$((NOW_TS - 2 * 3600))"
SQ_HEAD="$(git -C "$ROOT_SQ/wt-squash" rev-parse HEAD)"
git -C "$ROOT_SQ/wt-squash" push -q -u origin feat/squash-landed >/dev/null 2>&1
git -C "$REPO_SQ" merge -q --squash feat/squash-landed >/dev/null 2>&1
GIT_AUTHOR_DATE="@$((NOW_TS - 2 * 3600)) +0000" GIT_COMMITTER_DATE="@$((NOW_TS - 2 * 3600)) +0000" \
  git -C "$REPO_SQ" commit -qm "squash feat/squash-landed" >/dev/null 2>&1
git -C "$REPO_SQ" push -q origin main >/dev/null 2>&1
git -C "$ORIGIN_SQ" branch -D feat/squash-landed >/dev/null 2>&1
touch -d "@$((NOW_TS - 2 * 3600))" "$ROOT_SQ/wt-squash/.git"

gone_upstream_wt "$REPO_SQ" "$ROOT_SQ/wt-ok-branch" feat/gone-ok-only okonly keep-ok-only
OK_HEAD="$(git -C "$ROOT_SQ/wt-ok-branch" rev-parse HEAD)"

git -C "$REPO_SQ" worktree add -q -b feat/unlanded-keep "$ROOT_SQ/wt-unlanded" origin/main >/dev/null 2>&1
commit_at "$ROOT_SQ/wt-unlanded" "unlanded.txt" "unlanded" "unlanded" "$((NOW_TS - 2 * 3600))"
UNLANDED_HEAD="$(git -C "$ROOT_SQ/wt-unlanded" rev-parse HEAD)"
git -C "$ROOT_SQ/wt-unlanded" push -q -u origin feat/unlanded-keep >/dev/null 2>&1
git -C "$ORIGIN_SQ" branch -D feat/unlanded-keep >/dev/null 2>&1
touch -d "@$((NOW_TS - 2 * 3600))" "$ROOT_SQ/wt-unlanded/.git"

RUN_SQ="$(run_reap --root "$ROOT_SQ")"
assert_eq "squash-merged: worktree is removed as remove landed" "remove landed removed" "$(row "$RUN_SQ" /wt-squash)"
assert_dir_absent "squash-merged: worktree directory is gone" "$ROOT_SQ/wt-squash"
assert_eq "squash-merged: non-ancestor [gone] local branch is deleted after landed proof" "" \
  "$(git -C "$REPO_SQ" rev-parse -q --verify refs/heads/feat/squash-landed || true)"
SQ_REF="$(wt_field "$RUN_SQ" /wt-squash '.facts["worktree-reap"].recovery_ref')"
assert_eq "squash-merged: recovery ref preserves original branch HEAD" "$SQ_HEAD" \
  "$(git -C "$REPO_SQ" rev-parse -q --verify "$SQ_REF" || true)"
assert_eq "squash-merged: risk=ok [gone] worktree is removed" "remove landed removed" "$(row "$RUN_SQ" /wt-ok-branch)"
assert_eq "squash-merged: risk=ok non-ancestor local branch is not force-deleted" "$OK_HEAD" \
  "$(git -C "$REPO_SQ" rev-parse -q --verify refs/heads/feat/gone-ok-only || true)"
assert_eq "squash-merged: unlanded [gone] worktree stays in review stranded" "review stranded kept" \
  "$(row "$RUN_SQ" /wt-unlanded)"
assert_eq "squash-merged: unlanded [gone] branch is preserved" "$UNLANDED_HEAD" \
  "$(git -C "$REPO_SQ" rev-parse -q --verify refs/heads/feat/unlanded-keep || true)"

[[ $FAILED -eq 0 ]] || exit 1
