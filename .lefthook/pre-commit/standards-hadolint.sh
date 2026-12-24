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
checks_require_tool hadolint 'brew install hadolint, winget install hadolint.hadolint, or the binary from https://github.com/hadolint/hadolint/releases/latest' 'the Dockerfile lint'
if [ -f .hadolint.yaml ]; then
  exec hadolint --config .hadolint.yaml "$@"
elif [ -f .hadolint.yml ]; then
  exec hadolint --config .hadolint.yml "$@"
elif [ -f "$standards_root/.hadolint.yaml" ]; then
  exec hadolint --config "$standards_root/.hadolint.yaml" "$@"
fi
exec hadolint "$@"
