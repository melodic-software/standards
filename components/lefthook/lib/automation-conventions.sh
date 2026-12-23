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

_ac_run_node() {
  _ac_node_file="$1"
  _ac_node_path="$2"
  _ac_node_mode="$3"
  node -e '
const fs = require("node:fs");
const [file, keyPath, mode] = process.argv.slice(1);
let raw;
try {
  raw = fs.readFileSync(file === "-" ? 0 : file, "utf8");
} catch {
  process.exit(1);
}
if (raw.trim() === "") process.exit(1);
let cur;
try {
  cur = JSON.parse(raw);
} catch {
  process.exit(2);
}
if (cur === null || typeof cur !== "object" || Array.isArray(cur)) process.exit(1);
for (const seg of keyPath.split(".")) {
  if (cur === null || typeof cur !== "object" || Array.isArray(cur) || !Object.hasOwn(cur, seg)) {
    process.exit(1);
  }
  cur = cur[seg];
}
if (mode === "get") {
  if (typeof cur === "string" && cur.length > 0) {
    process.stdout.write(cur + "\n");
    process.exit(0);
  }
  if (typeof cur === "number" || typeof cur === "boolean") {
    process.stdout.write(String(cur) + "\n");
    process.exit(0);
  }
  process.exit(1);
}
if (!Array.isArray(cur)) process.exit(1);
const out = [];
for (const item of cur) {
  if (typeof item !== "string" && typeof item !== "number" && typeof item !== "boolean") {
    process.exit(2);
  }
  const s = String(item);
  if (s.length > 0) out.push(s);
}
if (out.length > 0) process.stdout.write(out.join("\n") + "\n");
' "$_ac_node_file" "$_ac_node_path" "$_ac_node_mode" 2>/dev/null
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
