#!/bin/sh
# shellcheck shell=sh
src=$(printf '%s\n' "$0" | tr '\134' '/')
case "$src" in
  */info/lefthook-remotes/*) ;;
  *) exit 0 ;;
esac
[ "$#" -gt 0 ] || exit 0

hook=standards-lint-js
standards_root=${src%/.lefthook/pre-commit/*}
# shellcheck source=../../components/lefthook/lib/biome-hook.sh
. "$standards_root/components/lefthook/lib/biome-hook.sh"

fallback_config=""
if [ ! -f biome.json ] && [ ! -f biome.jsonc ]; then
  exit_unless_biome_enforced "$hook"
  fallback_config="$standards_root/biome.jsonc"
fi
bin=$(find_biome "$hook") || exit 1

"$bin" lint ${fallback_config:+"--config-path=$fallback_config"} --no-errors-on-unmatched "$@" || exit $?
if [ "${HOOK_BIOME_COMPLEXITY_ENABLED:-true}" != "true" ] || grep -qs 'biome-complexity\.json' biome.json biome.jsonc; then
  exit 0
fi
command -v node >/dev/null 2>&1 || {
  echo "$hook: node is not on PATH, so complexity was not checked. Install it: https://nodejs.org/en/download" >&2
  exit 0
}
complexity_config="$PWD/.github/standards/biome/biome-complexity.json"
[ -f "$complexity_config" ] || complexity_config="$standards_root/components/biome/biome-complexity.json"
BIOME_BIN="$bin" BIOME_COMPLEXITY_CONFIG="$complexity_config" \
  exec node "$standards_root/components/lefthook/lib/biome-complexity-staged.mjs" "$@"
