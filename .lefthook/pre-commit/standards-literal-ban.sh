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
checks_require_tool node 'https://nodejs.org/en/download' 'the literal-ban policy check'
exec node "$standards_root/components/literal-ban-policy/check-literal-bans.mjs" \
  --root . \
  --policy "$standards_root/components/literal-ban-policy/policy.json" \
  --base HEAD --files "$@"
