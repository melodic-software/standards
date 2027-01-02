#!/bin/sh
# shellcheck source=../../components/lefthook/lib/shared-hook.sh
. "${0%[\\/].lefthook[\\/]*}/components/lefthook/lib/shared-hook.sh" || exit 1
[ "$#" -gt 0 ] || exit 0
checks_require_tool jq 'sudo apt-get install jq, brew install jq, winget install jqlang.jq, or https://jqlang.org/download/' 'the jq syntax check'
# shellcheck source=../../components/lefthook/lib/tool-scope.sh
. "$standards_root/components/lefthook/lib/tool-scope.sh" || exit 1
select_files_in_scope jq "$@"
compile() {
  jq "$@" </dev/null 2>&1 >/dev/null
}

check_json_lines() {
  name=$1
  # shellcheck disable=SC2016 # false-positive: $line and $number are jq variables
  errors=$(jq -nrR --arg file "$name" '
    def refuse_what_only_jq_reads:
      gsub("\"(\\\\.|[^\"\\\\])*\""; "") | scan("[^][{}:,[:space:]]+")
      | select(test("^(true|false|null|-?(0|[1-9][0-9]*)([.][0-9]+)?([eE][-+]?[0-9]+)?)$") | not)
      | error("\(.) is not valid in JSON");
    foreach inputs as $line (0; . + 1; . as $number
      | $line | try ((fromjson | empty), refuse_what_only_jq_reads)
        catch "\($file):\($number): \(split(" (while parsing")[0])")' <"$1" 2>&1) || errors="$name: $errors"
  [ -n "$errors" ] || return 0
  printf '%s\n' "$errors" >&2
  return 1
}

status=0
vars_file=$scratch/variables
files=$scratch/files
tr '\0' '\n' <"$in_scope" >"$files"
while IFS= read -r file; do
  [ -f "$file" ] || continue
  case "$file" in
    *.jsonl)
      check_json_lines "$file" || status=1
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
