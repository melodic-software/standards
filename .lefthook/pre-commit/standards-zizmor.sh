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
checks_require_tool zizmor 'https://docs.zizmor.sh/installation/' 'the GitHub Actions security scan'
if [ -f .github/zizmor.yml ]; then
  exec zizmor --offline --no-progress --config .github/zizmor.yml "$@"
elif [ -f .github/zizmor.yaml ]; then
  exec zizmor --offline --no-progress --config .github/zizmor.yaml "$@"
elif [ -f "$standards_root/.github/zizmor.yaml" ]; then
  exec zizmor --offline --no-progress --config "$standards_root/.github/zizmor.yaml" "$@"
fi
exec zizmor --offline --no-progress "$@"
