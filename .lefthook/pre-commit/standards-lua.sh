#!/bin/sh
src=$0
case "$src" in
  *\\*) src=$(printf '%s\n' "$src" | tr '\134' '/') ;;
  *) ;;
esac
case "$src" in
  */info/lefthook-remotes/*) ;;
  *) exit 0 ;;
esac
[ "$#" -gt 0 ] || exit 0
standards_root=${src%/.lefthook/pre-commit/*}
# shellcheck source=../../components/lefthook/lib/missing-tool.sh
. "$standards_root/components/lefthook/lib/missing-tool.sh" || exit 1

config_dir=$standards_root/components/lua
MAX_STYLUA_RUNS=5
pins='https://github.com/melodic-software/ci-workflows/blob/main/.github/actions/check-lua/action.yml'
not_a_fix='Not a fix: marking a file you maintain linguist-vendored or linguist-generated, or bypassing the hook.'

stop() {
  printf 'standards-lua: %s\n' "$1" >&2
  exit 1
}

is_set() {
  case "$1" in
    *': set' | *': true') return 0 ;;
    *) return 1 ;;
  esac
}

attributes=$(git check-attr linguist-vendored linguist-generated -- "$@") || exit 1
for file in "$@"; do
  shift
  IFS= read -r vendored
  IFS= read -r generated
  is_set "$vendored" || is_set "$generated" || set -- "$@" "$file"
done <<EOT
$attributes
EOT
[ "$#" -gt 0 ] || exit 0

globals_file=selene-std.yaml
[ ! -e selene-std.yml ] || globals_file=selene-std.yml

check_globals_files() {
  for name in selene-std.toml standards-lua.toml standards-lua.yml standards-lua.yaml lua51.toml lua51.yml lua51.yaml; do
    [ ! -e "$name" ] ||
      stop "$name in the repository root: selene reads it instead of the shared file, so the shared globals can be lost. Fix: move its globals into $globals_file with base: standards-lua, then delete $name. Not a fix: renaming it to another extension."
  done
  [ -e "$globals_file" ] || return 0
  [ "$globals_file" = selene-std.yaml ] || [ ! -e selene-std.yaml ] ||
    stop "$globals_file and selene-std.yaml in the repository root: selene reads only $globals_file. Fix: move the globals of both into selene-std.yaml with base: standards-lua, then delete $globals_file. Not a fix: deleting one without moving its globals."
  grep -Eq "^base:[[:space:]]+[\"']?standards-lua[\"']?[[:space:]]*(#.*)?\$" "$globals_file" ||
    stop "$globals_file has no line base: standards-lua, so the shared globals are lost. Fix: make that its top-level base. Not a fix: copying the shared globals into it."
}

stop_on_syntax_error() {
  stop "$1 cannot parse the files named above. Fix: correct the syntax there. Only Lua 5.1 parses, so write goto, //, bitwise operators and <const> in 5.1 forms. An unexpected character at 1:1 can be an invisible byte order mark: save the file as UTF-8 without one. Not a fix: lua_versions in $globals_file, because the released selene has no parser for another version. $not_a_fix"
}

stop_on_tool_failure() {
  stop "$1 failed (exit $2), so the Lua files are not checked. Fix: correct the cause named above. A globals file in the repository root needs base: standards-lua and no lua_versions, and every Lua file must be readable UTF-8. If no cause is named, install the version of $1 that $pins pins. $not_a_fix"
}

format() {
  runs=0
  until stylua --check --num-threads 1 --config-path "$config_dir/stylua.toml" -- "$@" >/dev/null 2>&1; do
    [ "$runs" -lt "$MAX_STYLUA_RUNS" ] ||
      stop "StyLua still rewrites a staged Lua file after $MAX_STYLUA_RUNS runs. Fix: 'stylua --check --config-path \"$config_dir/stylua.toml\" <file>' shows the lines that change each time; split that statement. Not a fix: a stylua: ignore comment."
    stylua --color=Never --num-threads 1 --config-path "$config_dir/stylua.toml" -- "$@" 2>"$errors"
    status=$?
    cat -- "$errors" >&2
    ! grep -q '^error: could not format file .*: error parsing:' "$errors" || stop_on_syntax_error StyLua
    [ "$status" -eq 0 ] || stop_on_tool_failure StyLua "$status"
    runs=$((runs + 1))
  done
}

count() {
  printf '%s\n' "$report" | sed -n "s/^\([0-9][0-9]*\) $1\$/\1/p"
}

lint() {
  report=$(selene --color=never --display-style=Quiet --config "$config_dir/selene.toml" -- "$@" 2>"$errors")
  status=$?
  findings=$(printf '%s\n' "$report" | grep -E '^.+:[0-9]+:[0-9]+: ')
  [ -z "$findings" ] || printf '%s\n' "$findings" >&2
  cat -- "$errors" >&2
  error_count=$(count errors)
  warning_count=$(count warnings)
  parse_error_count=$(count 'parse errors')
  if [ -s "$errors" ] || [ -z "$error_count" ] || [ -z "$warning_count" ] || [ -z "$parse_error_count" ] ||
    ! printf '%s\n' "$report" | grep -qx 'Results:'; then
    stop_on_tool_failure selene "$status"
  fi
  finding_count=$((error_count + warning_count))
  expected_status=0
  [ "$((finding_count + parse_error_count))" -eq 0 ] || expected_status=1
  [ "$status" -eq "$expected_status" ] || stop_on_tool_failure selene "$status"
  [ "$parse_error_count" -eq 0 ] || stop_on_syntax_error selene
  [ "$finding_count" -eq 0 ] ||
    stop "selene reports $finding_count findings, named above with their rule. Fix: correct the code there; https://kampfkarren.github.io/selene/lints/<rule>.html explains each rule. For undefined_variable, correct the spelling, or declare a global that the host provides, with its real shape, in $globals_file with base: standards-lua. For global_usage, declare the global and read it by its name. Only for a name known at run time, use the one accessor shown under Lint choices in https://github.com/melodic-software/standards/blob/main/components/lua/README.md. Not a fix: any: true, reading a fixed name through _G or getfenv, or any other selene: allow comment. $not_a_fix"
}

check_globals_files
checks_require_tool stylua "the version that $pins pins, from https://github.com/JohnnyMorganz/StyLua/releases"
checks_require_tool selene "the version that $pins pins, from https://github.com/Kampfkarren/selene/releases"
errors=$(mktemp) || exit 1
trap 'rm -f -- "$errors"' EXIT HUP INT TERM
format "$@"
lint "$@"
