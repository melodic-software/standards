#!/bin/sh
# shellcheck shell=sh
src=$(printf '%s\n' "$0" | tr '\134' '/')
case "$src" in
  */info/lefthook-remotes/*) ;;
  *) exit 0 ;;
esac
[ "$#" -gt 0 ] || exit 0
standards_root=${src%/.lefthook/pre-commit/*}
# shellcheck source=components/lefthook/lib/check-lib.sh
. "$standards_root/components/lefthook/lib/check-lib.sh" || exit 1
checks_require_tool node "Node.js from https://nodejs.org/en/download or the system package manager"
exec node "$standards_root/components/max-file-lines/check-max-file-lines.mjs" --files -- "$@"
