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
# shellcheck source=../../components/lefthook/lib/missing-tool.sh
. "$standards_root/components/lefthook/lib/missing-tool.sh" || exit 1
# shellcheck source=../../components/lefthook/lib/biome-hook.sh
. "$standards_root/components/lefthook/lib/biome-hook.sh" || exit 1

find_complexity_config() {
  complexity_config=""
  [ "${HOOK_BIOME_COMPLEXITY_DISABLED:-false}" != "true" ] || return 0
  if [ "${HOOK_BIOME_COMPLEXITY_ENABLED:-}" = "false" ]; then
    echo "$hook: HOOK_BIOME_COMPLEXITY_ENABLED=false is deprecated; use HOOK_BIOME_COMPLEXITY_DISABLED=true instead." >&2
    return 0
  fi
  ! grep -qs 'biome-complexity\.json' biome.json biome.jsonc || return 0
  complexity_config="$PWD/.github/standards/biome/biome-complexity.json"
  [ -f "$complexity_config" ] || complexity_config="$standards_root/components/biome/biome-complexity.json"
}

prepare_biome "$hook" "$standards_root"
if [ "$biome_policy" = new-errors ]; then
  find_complexity_config
  refuse_new_biome_errors "$complexity_config" "$@"
  exit
fi
run_biome lint "$@" || exit $?
find_complexity_config
[ -n "$complexity_config" ] || exit 0
require_node 'the complexity check'
BIOME_BIN="$biome_bin" BIOME_COMPLEXITY_CONFIG="$complexity_config" \
  node "$standards_root/components/lefthook/lib/biome-complexity-staged.mjs" "$@"
