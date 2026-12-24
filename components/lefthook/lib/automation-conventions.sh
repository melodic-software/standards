# shellcheck shell=sh

_ac_valid_path() {
  case "$1" in
    "" | .* | *. | *..* | *[!A-Za-z0-9_.]*) return 1 ;;
    *) return 0 ;;
  esac
}

_ac_check_source() {
  case "$1" in
    -) return 0 ;;
    "") return 2 ;;
    *)
      [ ! -L "$1" ] && [ -f "$1" ] && [ -r "$1" ]
      ;;
  esac
}

_ac_find_query_file() {
  case "$0" in
    */*) _ac_self_dir="${0%/*}" ;;
    *) _ac_self_dir=. ;;
  esac
  for _ac_dir in \
    "${AUTOMATION_CONVENTIONS_DIR:-$_ac_self_dir}" \
    "$_ac_self_dir" \
    "$_ac_self_dir/../lib" \
    "$_ac_self_dir/../lefthook/lib" \
    "$_ac_self_dir/../../lefthook/lib"; do
    _ac_query_file="$_ac_dir/automation-conventions-query.$1"
    [ ! -f "$_ac_query_file" ] || return 0
  done
  return 1
}

_ac_run_jq() {
  _ac_jq_rc=0
  if [ "$2" = "-" ]; then
    jq -rs --arg mode "$1" --arg key_path "$3" -f "$_ac_query_file" 2>/dev/null || _ac_jq_rc=$?
  else
    jq -rs --arg mode "$1" --arg key_path "$3" -f "$_ac_query_file" -- "$2" 2>/dev/null || _ac_jq_rc=$?
  fi
  case "$_ac_jq_rc" in
    0) return 0 ;;
    4) return 1 ;;
    *) return 2 ;;
  esac
}

_ac_query() {
  [ "$#" -eq 3 ] || return 2
  _ac_valid_path "$3" || return 2
  _ac_check_source "$2" || return "$?"
  if command -v jq >/dev/null 2>&1 && _ac_find_query_file jq; then
    _ac_run_jq "$@"
  elif command -v node >/dev/null 2>&1 && _ac_find_query_file mjs; then
    node "$_ac_query_file" "$2" "$3" "$1" 2>/dev/null
  else
    return 3
  fi
}

automation_conventions_get() {
  _ac_query get "$@"
}

automation_conventions_list() {
  _ac_query list "$@"
}

automation_conventions_unread_reason() {
  if [ "$1" -ne 3 ]; then
    printf 'does not parse'
    return 0
  fi
  if command -v jq >/dev/null 2>&1; then
    _ac_missing=jq
  elif command -v node >/dev/null 2>&1; then
    _ac_missing=mjs
  else
    printf '%s' 'was not read, because neither jq nor node is on PATH. Fix: install jq (https://jqlang.org/download/) or Node.js (https://nodejs.org/en/download). Not a fix: deleting the file or the settings in it'
    return 0
  fi
  printf '%s' "was not read, because automation-conventions-query.$_ac_missing is not beside automation-conventions.sh. Fix: copy it there from components/lefthook/lib of melodic-software/standards. Not a fix: deleting the file or the settings in it"
}
