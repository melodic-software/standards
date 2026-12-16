#!/bin/sh
# shellcheck shell=sh
src=$(printf '%s\n' "$0" | tr '\134' '/')
case "$src" in
  */info/lefthook-remotes/*) ;;
  *) exit 0 ;;
esac
[ "$#" -gt 0 ] || exit 0
if [ -x node_modules/.bin/biome ]; then
  bin=node_modules/.bin/biome
elif command -v biome >/dev/null 2>&1; then
  bin=biome
else
  echo 'standards-format-js: biome is not installed (node_modules/.bin/biome or PATH). Install it: https://biomejs.dev/guides/getting-started/' >&2
  exit 1
fi
if [ -f biome.json ] || [ -f biome.jsonc ]; then
  exec "$bin" format --write --no-errors-on-unmatched "$@"
fi
exec "$bin" format --write --no-errors-on-unmatched --config-path "${src%/*}/../../components/biome/biome.json" "$@"
