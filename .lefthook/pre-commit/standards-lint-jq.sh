#!/bin/sh
# shellcheck shell=sh
src=$(printf '%s\n' "$0" | tr '\134' '/')
case "$src" in
  */info/lefthook-remotes/*) ;;
  *) exit 0 ;;
esac
[ "$#" -gt 0 ] || exit 0
standards_root=${src%/.lefthook/pre-commit/*}
# shellcheck source=../../components/lefthook/lib/missing-tool.sh
. "$standards_root/components/lefthook/lib/missing-tool.sh" || exit 1
checks_require_tool jq 'https://jqlang.org/download/' 'the jq syntax check'
status=0
for file in "$@"; do
  [ -f "$file" ] || continue
  if ! err=$(jq -n -f "$file" 2>&1 >/dev/null); then
    printf '%s: %s\n' "$file" "$err" >&2
    status=1
  fi
done
exit "$status"
