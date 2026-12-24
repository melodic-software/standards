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
checks_require_tool jq 'sudo apt-get install jq, brew install jq, winget install jqlang.jq, or https://jqlang.org/download/' 'the jq syntax check'
compile() {
  jq "$@" </dev/null 2>&1 >/dev/null
}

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
  case "$file" in
    */*) directory=${file%/*} ;;
    *) directory=. ;;
  esac
  err=$(compile -L "$directory" "$@" -f "$file") && continue
  case "$err" in
    *'Top-level program not given'*)
      module=${file##*/}
      err=$(compile -L "$directory" "$@" -n "include \"${module%.jq}\"; empty") && continue
      ;;
    *) ;;
  esac
  printf '%s: %s\n' "$file" "$err" >&2
  status=1
done
exit "$status"
