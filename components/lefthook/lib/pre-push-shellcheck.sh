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

raw_paths="$CHECKS_TMP/changed-paths"
: >"$raw_paths"
while read -r base tip; do
  [[ -n "$base" && -n "$tip" ]] || continue
  git -c core.quotePath=false diff --name-only -z --diff-filter=ACMR "$base" "$tip" -- >>"$raw_paths" 2>/dev/null || {
    checks_tool_failed git "$?" 'listing branch-changed files'
    exit 1
  }
done <"$CHECKS_TMP/push-ranges"
[[ -s "$raw_paths" ]] || exit 0

shell_files=()
seen_paths=$'\n'
while IFS= read -r -d '' f; do
  if [[ "$f" != *$'\n'* ]]; then
    [[ "$seen_paths" != *$'\n'"$f"$'\n'* ]] || continue
    seen_paths+="$f"$'\n'
  fi
  if [[ -f "$f" && ! -L "$f" ]] && is_shell_file "$f"; then
    shell_files+=("$f")
  fi
done <"$raw_paths"
((${#shell_files[@]})) || exit 0

checks_require_tool shellcheck 'https://github.com/koalaman/shellcheck#installing' 'the full ShellCheck check'
rcfile="$(shellcheck_resolve_rcfile "$standards_root")"

SHELLCHECK_SOURCE_TREE=""
cleanup_all() {
  local rc=$?
  rm -rf -- ${SHELLCHECK_SOURCE_TREE:+"$SHELLCHECK_SOURCE_TREE"}
  checks_finish "$rc" || exit 1
}
trap cleanup_all EXIT
shellcheck_prepare_sources standards-pre-push-shellcheck "${shell_files[@]}" || exit 1

printf '%s\0' "${shell_files[@]}" | shellcheck_run_parallel full "$rcfile" "$SHELLCHECK_SOURCE_TREE"
