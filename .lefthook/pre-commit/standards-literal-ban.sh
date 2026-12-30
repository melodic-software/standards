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
checks_require_tool node 'https://nodejs.org/en/download' 'the literal-ban policy check'
if git rev-parse -q --verify MERGE_HEAD >/dev/null 2>&1; then
  set -- --base MERGE_HEAD --files "$@"
else
  set -- --files "$@"
fi
exec node "$standards_root/components/lefthook/lib/literal-ban-staged.mjs" \
  --root . \
  --policy "$standards_root/components/literal-ban-policy/policy.json" \
  --base HEAD "$@"
