#!/bin/sh
# shellcheck source=../../components/lefthook/lib/shared-hook.sh
. "${0%[\\/].lefthook[\\/]*}/components/lefthook/lib/shared-hook.sh" || exit 1
[ "$#" -gt 0 ] || exit 0
if [ "$(uname -s)" != Linux ]; then
  echo 'standards-lint-systemd: skipped, because only Linux has systemd-analyze. CI checks the unit files.' >&2
  exit 0
fi
checks_require_tool systemd-analyze 'sudo apt-get install systemd, or the systemd package of your distribution' 'the systemd unit check'

missing_here=': (Command .+ is not executable: No such file or directory|service .+ not loaded, socket cannot be started\.)$'
any_unit='\.(service|socket|timer|target|mount|automount|swap|path|slice|scope|device)([^[:alnum:]]|$)|\.d/[^/]+\.conf:[0-9]+: '
root=$(pwd -P)
status=0
reported=
stand_ins=$(mktemp -d) || exit 1
trap 'rm -rf -- "$stand_ins"' EXIT HUP INT TERM

escape() {
  printf '%s\n' "$1" | sed 's/[][\.^$*+?(){}|]/\\&/g'
}

match_unit() {
  escape "$1" | sed 's/@\\\./@[^\/[:space:]]*\\./g'
}

report() {
  status=1
  fresh=$(printf '%s\n' "$1" | grep -Fxv -e "$reported") || return 0
  printf '%s\n' "$fresh" >&2
  reported="$reported
$fresh"
}

verify() {
  target=$1
  shown=$2
  counted_lines=$3
  output=$(LC_ALL=C systemd-analyze verify --man=no --recursive-errors=no "$target" 2>&1)
  exit_code=$?
  [ "$exit_code" -ne 0 ] || return 0
  if ! printf '%s\n' "$output" | grep -v '^Failed to prepare filename ' | grep -Eq "$any_unit"; then
    report "$shown: systemd-analyze judged no unit (exit $exit_code): ${output:-no message}"
    return 0
  fi
  output=$(printf '%s\n' "$output" | grep -E "$counted_lines" | grep -Ev "$missing_here") || return 0
  report "$(printf '%s\n' "$output" | sed "s|^$stand_ins/|$(printf '%s\n' "$folder" | sed 's/[&|\\]/\\&/g')|")"
}

check_unit() {
  name=$(match_unit "${1##*/}")
  folder=${1%"${1##*/}"}
  verify "$1" "$1" "(^|[/[:space:]'\"\`])$name([:[:space:]'\"\`]|\$)|^$(escape "$root/$folder")$name\\.d/"
}

check_drop_in() {
  drop_in_folder=${1%/*}
  drop_in_folder=${drop_in_folder##*/}
  folder=${1%"$drop_in_folder/"*}
  unit=${drop_in_folder%.d}
  case "$unit" in
    *.*) ;;
    *) unit=any.$unit ;;
  esac
  if [ -s "$folder$unit" ] || [ -s "$folder${unit%%@*}@.${unit##*.}" ]; then
    verify "$root/$folder$unit" "$1" "^$(escape "$root/$1"):|^$(match_unit "$unit"): "
    return
  fi
  copy=$stand_ins/$drop_in_folder/${1##*/}
  if mkdir -p "$stand_ins/$drop_in_folder" && cat -- "$1" >"$copy" && echo '[Unit]' >"$stand_ins/$unit"; then
    verify "$stand_ins/$unit" "$1" "^$(escape "$copy"):"
  else
    report "$1: not checked, because it could not be copied beside a stand-in for $unit"
  fi
}

for file in "$@"; do
  case "$file" in
    *.d/*.conf) check_drop_in "$file" ;;
    *) check_unit "$file" ;;
  esac
done
exit "$status"
