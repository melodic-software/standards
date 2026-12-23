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
if [ -x node_modules/.bin/markdownlint-cli2 ]; then
  bin=node_modules/.bin/markdownlint-cli2
elif command -v markdownlint-cli2 >/dev/null 2>&1; then
  bin=markdownlint-cli2
else
  checks_missing_tool markdownlint-cli2 'npm ci if package.json lists markdownlint-cli2, otherwise npm install --global markdownlint-cli2'
fi
std_cfg="${src%/*}/../../.markdownlint-cli2.jsonc"
exec "$bin" --fix --config "$std_cfg" "$@"
