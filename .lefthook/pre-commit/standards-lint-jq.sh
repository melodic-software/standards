#!/bin/sh
# shellcheck shell=sh
src=$(printf '%s\n' "$0" | tr '\134' '/')
case "$src" in
  */info/lefthook-remotes/*) ;;
  *) exit 0 ;;
esac
[ "$#" -gt 0 ] || exit 0
standards_root=${src%/.lefthook/pre-commit/*}
# shellcheck source=../../components/lefthook/lib/missing-tool.sh
. "$standards_root/components/lefthook/lib/missing-tool.sh" || exit 1
checks_require_tool jq 'https://jqlang.org/download/' 'the jq syntax check'
status=0
vars_file=$(mktemp) || exit 1
trap 'rm -f "$vars_file"' EXIT HUP INT TERM
for file in "$@"; do
  [ -f "$file" ] || continue
  grep -oE '\$[A-Za-z_][A-Za-z0-9_]*' "$file" 2>/dev/null | sed 's/^\$//' | sort -u >"$vars_file"
  set --
  while IFS= read -r var; do
    case "$var" in
      '' | ENV | __loc__) ;;
      *) set -- "$@" --arg "$var" "" ;;
    esac
  done <"$vars_file"
  if ! err=$(jq "$@" -f "$file" </dev/null 2>&1 >/dev/null); then
    printf '%s: %s\n' "$file" "$err" >&2
    status=1
  fi
done
exit "$status"
