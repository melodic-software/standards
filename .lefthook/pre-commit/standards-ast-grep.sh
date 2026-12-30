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
checks_require_tool ast-grep 'npm install --global @ast-grep/cli, or https://ast-grep.github.io/guide/quick-start.html#installation'
checks_require_tool node 'https://nodejs.org/en/download'
exec node "$standards_root/components/lefthook/lib/ast-grep-staged.mjs" "$@"
