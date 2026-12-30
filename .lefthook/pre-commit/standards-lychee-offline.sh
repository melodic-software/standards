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
checks_require_tool lychee 'https://lychee.cli.rs/installation/' 'the offline link check'

patterns=""
if [ -f automation.json ]; then
  command -v jq >/dev/null 2>&1 || checks_require_tool node 'https://nodejs.org/en/download' 'the offline link check'
  # shellcheck source=../../components/lefthook/lib/automation-conventions.sh
  . "$standards_root/components/lefthook/lib/automation-conventions.sh" || exit 1
  AUTOMATION_CONVENTIONS_DIR="$standards_root/components/lefthook/lib"
  ac_rc=0
  patterns=$(automation_conventions_get_line automation.json checks.runChecks.lycheeOfflineExclude) || ac_rc=$?
  case "$ac_rc" in
    0 | 1) ;;
    *)
      printf 'standards-lychee-offline: automation.json %s.\n' \
        "$(automation_conventions_unread_reason "$ac_rc" checks.runChecks.lycheeOfflineExclude)" >&2
      exit 1
      ;;
  esac
fi

n=$#
set -- "$@" --offline --no-progress --config "$standards_root/lychee.toml"
if [ -e lychee.toml ] || [ -L lychee.toml ]; then
  set -- "$@" --config lychee.toml
fi
if [ -n "$patterns" ]; then
  set -f
  for pattern in $patterns; do
    set -- "$@" --exclude-path "$pattern"
  done
  set +f
fi
set -- "$@" --
while [ "$n" -gt 0 ]; do
  set -- "$@" "$1"
  shift
  n=$((n - 1))
done
exec lychee "$@"
