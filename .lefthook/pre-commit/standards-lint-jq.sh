#!/bin/sh
# shellcheck source=../../components/lefthook/lib/shared-hook.sh
. "${0%[\\/].lefthook[\\/]*}/components/lefthook/lib/shared-hook.sh" || exit 1
[ "$#" -gt 0 ] || exit 0
for file in "$@"; do
  case "$file" in
    *.jsonl) continue ;;
    *) checks_require_tool jq 'sudo apt-get install jq, brew install jq, winget install jqlang.jq, or https://jqlang.org/download/' 'the jq syntax check' ;;
  esac
  break
done
# shellcheck source=../../components/lefthook/lib/tool-scope.sh
. "$standards_root/components/lefthook/lib/tool-scope.sh" || exit 1
select_files_in_scope jq "$@"
compile() {
  jq "$@" </dev/null 2>&1 >/dev/null
}

status=0
vars_file=$scratch/variables
files=$scratch/files
tr '\0' '\n' <"$in_scope" >"$files"
while IFS= read -r file; do
  [ -f "$file" ] || continue
  case "$file" in
    *.jsonl)
      node "$standards_root/components/lefthook/lib/json-lines.mjs" "$file" || status=1
      continue
      ;;
    *) ;;
  esac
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
done <"$files"
exit "$status"
