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

_ac_run_jq() {
  _ac_jq_file="$1"
  _ac_jq_path="$2"
  _ac_jq_filter="$3"
  _ac_jq_rc=0
  if [ "$_ac_jq_file" = "-" ]; then
    jq -rs --arg p "$_ac_jq_path" "$_ac_jq_filter" 2>/dev/null || _ac_jq_rc=$?
  else
    jq -rs --arg p "$_ac_jq_path" "$_ac_jq_filter" -- "$_ac_jq_file" 2>/dev/null || _ac_jq_rc=$?
  fi
  case "$_ac_jq_rc" in
    0) return 0 ;;
    4) return 1 ;;
    *) return 2 ;;
  esac
}

_ac_find_query_script() {
  _ac_query_script=""
  if [ -n "${AUTOMATION_CONVENTIONS_DIR:-}" ] && [ -f "$AUTOMATION_CONVENTIONS_DIR/automation-conventions-query.mjs" ]; then
    _ac_query_script="$AUTOMATION_CONVENTIONS_DIR/automation-conventions-query.mjs"
    return 0
  fi
  case "$0" in
    */*) _ac_self_dir="${0%/*}" ;;
    *) _ac_self_dir=. ;;
  esac
  for _ac_cand in \
    "$_ac_self_dir/automation-conventions-query.mjs" \
    "$_ac_self_dir/../lib/automation-conventions-query.mjs" \
    "$_ac_self_dir/../lefthook/lib/automation-conventions-query.mjs" \
    "$_ac_self_dir/../../lefthook/lib/automation-conventions-query.mjs"; do
    if [ -f "$_ac_cand" ]; then
      _ac_query_script="$_ac_cand"
      return 0
    fi
  done
  return 1
}

_ac_run_node() {
  _ac_node_file="$1"
  _ac_node_path="$2"
  _ac_node_mode="$3"
  _ac_find_query_script || return 2
  node "$_ac_query_script" "$_ac_node_file" "$_ac_node_path" "$_ac_node_mode" 2>/dev/null
}

automation_conventions_get() {
  [ "$#" -eq 2 ] || return 2
  _ac_valid_path "$2" || return 2
  _ac_check_source "$1" || return "$?"
  if command -v jq >/dev/null 2>&1; then
    _ac_run_jq "$1" "$2" '
      if length == 0 then "" | halt_error(4)
      elif length != 1 then "" | halt_error(5)
      else
        (reduce ($p | split("."))[] as $seg (.[0];
          if type == "object" and has($seg) then .[$seg] else null end
        )) as $v
        | if ($v | type) == "string" and ($v | length) > 0 then $v
          elif ($v | type) == "number" or ($v | type) == "boolean" then ($v | tostring)
          else "" | halt_error(4)
          end
      end'
    return "$?"
  fi
  if command -v node >/dev/null 2>&1; then
    _ac_run_node "$1" "$2" get
    return "$?"
  fi
  return 2
}

automation_conventions_list() {
  [ "$#" -eq 2 ] || return 2
  _ac_valid_path "$2" || return 2
  _ac_check_source "$1" || return "$?"
  if command -v jq >/dev/null 2>&1; then
    _ac_run_jq "$1" "$2" '
      if length == 0 then "" | halt_error(4)
      elif length != 1 then "" | halt_error(5)
      else
        (reduce ($p | split("."))[] as $seg (.[0];
          if type == "object" and has($seg) then .[$seg] else null end
        )) as $v
        | if ($v | type) != "array" then "" | halt_error(4)
          elif ($v | all(type == "string" or type == "number" or type == "boolean")) | not then "" | halt_error(5)
          else $v[] | tostring | select(length > 0)
          end
      end'
    return "$?"
  fi
  if command -v node >/dev/null 2>&1; then
    _ac_run_node "$1" "$2" list
    return "$?"
  fi
  return 2
}
