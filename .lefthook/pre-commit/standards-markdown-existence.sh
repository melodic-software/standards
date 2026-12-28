#!/bin/sh
src=$(printf '%s\n' "$0" | tr '\134' '/')
case "$src" in
  */info/lefthook-remotes/*) ;;
  *) exit 0 ;;
esac
[ "$#" -gt 0 ] || exit 0
# Not rolled out to consumers: only the repository that owns the component runs it.
[ -f components/markdown-existence/policy.json ] || exit 0
standards_root=${src%/.lefthook/pre-commit/*}
# shellcheck source=../../components/lefthook/lib/missing-tool.sh
. "$standards_root/components/lefthook/lib/missing-tool.sh" || exit 1
checks_require_tool node 'https://nodejs.org/en/download'
exec node "$standards_root/components/markdown-existence/check-markdown-existence.mjs" --files -- "$@"
