#!/usr/bin/env bash
case "$0" in
  */*) here="${0%/*}" ;;
  *) here=. ;;
esac
case "$here" in
  [\\/]* | [A-Za-z]:[\\/]*) ;;
  *) here="$PWD/$here" ;;
esac
lib="$here/check-lib.sh"
# shellcheck source=check-lib.sh
. "$lib" || exit 1

set -uo pipefail
checks_init pre-push "$@" || exit 0
[[ -s "$CHECKS_TMP/push-ranges" ]] || exit 0
repo_root="$PWD"

profile="${STANDARDS_PRE_PUSH_PREFLIGHT_PROFILE:-fast}"
only="${STANDARDS_PRE_PUSH_PREFLIGHT_ONLY:-}"

has_gh_preflight() {
  command -v gh >/dev/null 2>&1 || return 1
  gh preflight --help >/dev/null 2>&1
}

status=0
tip_idx=0
checked_preflight=""
head_sha="$(git -C "$repo_root" rev-parse --verify --quiet HEAD 2>/dev/null || true)"
dirty_tree="$(git -C "$repo_root" status --porcelain 2>/dev/null || true)"

while read -r base tip; do
  [[ -n "$base" && -n "$tip" ]] || continue
  raw_paths="$CHECKS_TMP/preflight-changed-$tip_idx"
  git -c core.quotePath=false diff --name-only -z --diff-filter=ACMR "$base" "$tip" -- >"$raw_paths" 2>/dev/null || {
    checks_tool_failed git "$?" 'listing branch-changed files'
    exit 1
  }
  if [[ ! -s "$raw_paths" ]]; then
    tip_idx=$((tip_idx + 1))
    continue
  fi

  if [[ -z "$checked_preflight" ]]; then
    if ! has_gh_preflight; then
      printf 'NOTICE: gh-preflight not installed, so the pre-push preflight check was skipped. Install: gh extension install melodic-software/gh-preflight\n' >&2
      exit 0
    fi
    checked_preflight=1
  fi

  cmd=(gh preflight check --changed --profile="$profile")
  if git -C "$repo_root" rev-parse --verify --quiet "${base}^{commit}" >/dev/null 2>&1; then
    cmd+=(--base "$base")
  fi
  if [[ -n "$only" ]]; then
    cmd+=(--only "$only")
  fi

  if [[ "$tip" == "$head_sha" && -z "$dirty_tree" ]]; then
    (cd "$repo_root" && "${cmd[@]}")
    rc=$?
  else
    tip_dir="$CHECKS_TMP/preflight-tip-$tip_idx"
    if ! git -C "$repo_root" worktree add --detach --quiet "$tip_dir" "$tip" >/dev/null 2>&1; then
      checks_tool_failed git "$?" "checking out pushed commit $tip"
      exit 1
    fi
    (cd "$tip_dir" && "${cmd[@]}")
    rc=$?
    git -C "$repo_root" worktree remove --force "$tip_dir" >/dev/null 2>&1 || rm -rf -- "$tip_dir"
  fi

  ((rc == 0)) || status=$rc
  tip_idx=$((tip_idx + 1))
done <"$CHECKS_TMP/push-ranges"

exit "$status"
