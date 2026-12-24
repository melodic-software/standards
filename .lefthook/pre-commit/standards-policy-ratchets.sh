#!/bin/sh
# shellcheck shell=sh
src=$(printf '%s\n' "$0" | tr '\134' '/')
case "$src" in
  */info/lefthook-remotes/*) ;;
  *) exit 0 ;;
esac
[ -f automation.json ] || git cat-file -e HEAD:./automation.json 2>/dev/null || exit 0
standards_root=${src%/.lefthook/pre-commit/*}
# shellcheck source=../../components/lefthook/lib/missing-tool.sh
. "$standards_root/components/lefthook/lib/missing-tool.sh" || exit 1
checks_require_tool node 'https://nodejs.org/en/download'
exec node "$standards_root/components/lefthook/lib/policy-ratchets-staged.mjs"
