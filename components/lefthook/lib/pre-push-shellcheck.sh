#!/bin/sh
# shellcheck shell=bash
case "$0" in
  */*) here="${0%/*}" ;;
  *) here=. ;;
esac
case "$here" in
  [\\/]* | [A-Za-z]:[\\/]*) ;;
  *) here="$PWD/$here" ;;
esac
standards_root="${here%/components/lefthook/lib}"
lib="$here/check-lib.sh"
# shellcheck source=check-lib.sh
. "$lib" || exit 1
# shellcheck source=shell-files.sh
. "$here/shell-files.sh" || exit 1
# shellcheck source=shellcheck-run.sh
. "$here/shellcheck-run.sh" || exit 1

set -uo pipefail
checks_init pre-push "$@" || exit 0

if [[ ! -s "$CHECKS_TMP/push-ranges" ]]; then
  remote="${1:-origin}"
  remote_head="$(checks_remote_head "$remote")"
  if [[ -n "$remote_head" ]]; then
    head_sha="$(git rev-parse --verify --quiet HEAD 2>/dev/null || true)"
    base_sha=""
    [[ -z "$head_sha" ]] || base_sha="$(git merge-base "$head_sha" "$remote_head" 2>/dev/null || true)"
    [[ -z "$head_sha" ]] || printf '%s %s\n' "${base_sha:-$CHECKS_EMPTY_TREE}" "$head_sha" >"$CHECKS_TMP/push-ranges"
  fi
fi
[[ -s "$CHECKS_TMP/push-ranges" ]] || exit 0

is_tip_shell_file() {
  local tip="$1" path="$2" first_line=""
  case "${path##*/}" in
    *.sh | *.bash) checks_regular_file --tip "$tip" "$path" ;;
    *.*) return 1 ;;
    *)
      checks_regular_file --tip "$tip" "$path" || return 1
      IFS= read -r first_line < <(git show "$tip:$path" 2>/dev/null) || :
      is_shell_first_line "$first_line"
      ;;
  esac
}

status=0
tip_idx=0
checked_tool=""
while read -r base tip; do
  [[ -n "$base" && -n "$tip" ]] || continue
  raw_paths="$CHECKS_TMP/changed-$tip_idx"
  git -c core.quotePath=false diff --name-only -z --diff-filter=ACMR "$base" "$tip" -- >"$raw_paths" 2>/dev/null || {
    checks_tool_failed git "$?" 'listing branch-changed files'
    exit 1
  }
  [[ -s "$raw_paths" ]] || {
    tip_idx=$((tip_idx + 1))
    continue
  }

  shell_files=()
  seen_paths=$'\n'
  while IFS= read -r -d '' f; do
    if [[ "$f" != *$'\n'* ]]; then
      [[ "$seen_paths" != *$'\n'"$f"$'\n'* ]] || continue
      seen_paths+="$f"$'\n'
    fi
    if is_tip_shell_file "$tip" "$f"; then
      shell_files+=("$f")
    fi
  done <"$raw_paths"
  if ((${#shell_files[@]} == 0)); then
    tip_idx=$((tip_idx + 1))
    continue
  fi

  if [[ -z "$checked_tool" ]]; then
    checks_require_tool shellcheck 'https://github.com/koalaman/shellcheck#installing' 'the full ShellCheck check'
    checked_tool=1
  fi

  tip_dir="$CHECKS_TMP/tip-$tip_idx"
  tip_index="$CHECKS_TMP/tip-$tip_idx.index"
  mkdir -p "$tip_dir"
  GIT_INDEX_FILE="$tip_index" git read-tree "$tip" || {
    checks_tool_failed git "$?" "reading commit $tip"
    exit 1
  }
  GIT_INDEX_FILE="$tip_index" git checkout-index --prefix="$tip_dir/" -f -a || {
    checks_tool_failed git "$?" "materializing commit $tip"
    exit 1
  }

  (
    cd "$tip_dir" || exit 1
    rcfile="$(shellcheck_resolve_rcfile "$standards_root")"
    SHELLCHECK_SOURCE_TREE=""
    trap 'rm -rf -- ${SHELLCHECK_SOURCE_TREE:+"$SHELLCHECK_SOURCE_TREE"}' EXIT HUP INT TERM
    shellcheck_prepare_sources standards-pre-push-shellcheck "${shell_files[@]}" || exit 1
    printf '%s\0' "${shell_files[@]}" | shellcheck_run_parallel full "$rcfile" "$SHELLCHECK_SOURCE_TREE"
  )
  rc=$?
  ((rc == 0)) || status=$rc
  rm -rf -- "$tip_dir" "$tip_index"
  tip_idx=$((tip_idx + 1))
done <"$CHECKS_TMP/push-ranges"

exit "$status"
