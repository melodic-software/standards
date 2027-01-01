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
any_unit='\.(service|socket|timer|target|mount|automount|swap|path|slice|scope|device)([^[:alnum:]]|$)'
status=0
for unit in "$@"; do
  output=$(LC_ALL=C systemd-analyze verify --man=no --recursive-errors=no "$unit" 2>&1)
  exit_code=$?
  [ "$exit_code" -ne 0 ] || continue
  if ! printf '%s\n' "$output" | grep -Eq "$any_unit"; then
    output="$unit: systemd-analyze judged no unit (exit $exit_code): ${output:-no message}"
  else
    name=$(printf '%s\n' "${unit##*/}" | sed 's/[][\.^$*+?(){}|]/\\&/g; s/@\\\./@[^\/[:space:]]*\\./g')
    output=$(printf '%s\n' "$output" | grep -E "(^|[/[:space:]'\"\`])$name([:[:space:]'\"\`]|\$)" | grep -Ev "$missing_here") || continue
  fi
  printf '%s\n' "$output" >&2
  status=1
done
exit "$status"
