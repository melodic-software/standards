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
# shellcheck source=../../components/lefthook/lib/shell-files.sh
. "$standards_root/components/lefthook/lib/shell-files.sh" || exit 1
for f in "$@"; do
  shift
  if is_shell_file "$f"; then set -- "$@" "$f"; fi
done
[ "$#" -gt 0 ] || exit 0
checks_require_tool shfmt 'https://github.com/mvdan/sh#shfmt'
exec shfmt -w -- "$@"
