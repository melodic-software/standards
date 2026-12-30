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
checks_require_tool actionlint 'https://github.com/kjanat/actionlint/releases (rhysd/actionlint rejects syntax that our workflows use)'
# https://github.com/rhysd/actionlint/issues/763
if [ -f .github/actionlint.yaml ] || [ -f .github/actionlint.yml ]; then
  exec actionlint -oneline -shellcheck= -pyflakes= -- "$@"
fi
exec actionlint -oneline -shellcheck= -pyflakes= -config-file "${src%/*}/../../.github/actionlint.yaml" -- "$@"
