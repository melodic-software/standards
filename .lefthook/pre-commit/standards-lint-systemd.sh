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
if [ "$(uname -s)" != Linux ]; then
  echo 'standards-lint-systemd: skipped, because only Linux has systemd-analyze. CI checks the unit files.' >&2
  exit 0
fi
standards_root=${src%/.lefthook/pre-commit/*}
# shellcheck source=../../components/lefthook/lib/missing-tool.sh
. "$standards_root/components/lefthook/lib/missing-tool.sh" || exit 1
checks_require_tool systemd-analyze 'sudo apt-get install systemd, or the systemd package of your distribution' 'the systemd unit check'

missing_here=': (Command .+ is not executable: No such file or directory|service .+ not loaded, socket cannot be started\.)$'
status=0
# Why: in one call for all files, systemd-analyze reads only the first of two units with the same name.
for unit in "$@"; do
  output=$(LC_ALL=C systemd-analyze verify --man=no --recursive-errors=no "$unit" 2>&1) && continue
  [ -n "$output" ] || output="$unit: systemd-analyze failed without a message"
  printf '%s\n' "$output" | grep -Ev "$missing_here" >&2 && status=1
done
exit "$status"
