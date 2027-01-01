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
never_started='^Failed to (initialize manager|set unit load path): '
status=0
for unit in "$@"; do
  output=$(LC_ALL=C systemd-analyze verify --man=no --recursive-errors=no "$unit" 2>&1)
  exit_code=$?
  [ "$exit_code" -ne 0 ] || continue
  if [ -z "$output" ]; then
    output="$unit: systemd-analyze failed without a message (exit $exit_code)"
  elif [ "$exit_code" -eq 1 ] && ! printf '%s\n' "$output" | grep -Eq "$never_started"; then
    name=$(printf '%s\n' "${unit##*/}" | sed 's/[][\.^$*+?(){}|]/\\&/g; s/@\\\./@[^\/[:space:]]*\\./g')
    output=$(printf '%s\n' "$output" | grep -E "(^|[/[:space:]'\"\`])$name([:[:space:]'\"\`]|\$)" | grep -Ev "$missing_here") || continue
  fi
  printf '%s\n' "$output" >&2
  status=1
done
exit "$status"
