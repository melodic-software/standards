#!/bin/sh
# shellcheck shell=sh
src=$(printf '%s\n' "$0" | tr '\134' '/')
case "$src" in
  */info/lefthook-remotes/*) ;;
  *) exit 0 ;;
esac
[ "$#" -gt 0 ] || exit 0
if [ -x node_modules/.bin/markdownlint-cli2 ]; then
  bin=node_modules/.bin/markdownlint-cli2
elif command -v markdownlint-cli2 >/dev/null 2>&1; then
  bin=markdownlint-cli2
else
  echo 'standards-format-markdown: markdownlint-cli2 is not installed (node_modules/.bin/markdownlint-cli2 or PATH).' >&2
  exit 1
fi
std_cfg="${src%/*}/../../.markdownlint-cli2.jsonc"
if [ -f .markdownlint-cli2.jsonc ]; then
  exec "$bin" --fix --config "$std_cfg" --config .markdownlint-cli2.jsonc "$@"
fi
exec "$bin" --fix --config "$std_cfg" "$@"
