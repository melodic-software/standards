#!/bin/sh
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

complexity_layer=with-complexity
if [ "${HOOK_BIOME_COMPLEXITY_DISABLED:-false}" = "true" ]; then
  complexity_layer=""
elif [ "${HOOK_BIOME_COMPLEXITY_ENABLED:-}" = "false" ]; then
  echo "$hook: HOOK_BIOME_COMPLEXITY_ENABLED=false is deprecated; use HOOK_BIOME_COMPLEXITY_DISABLED=true instead." >&2
  complexity_layer=""
fi

prepare_biome "$hook" "$standards_root" commit "$complexity_layer"
if [ "$biome_policy" = new-errors ]; then
  refuse_new_biome_errors "$@"
  exit
fi
run_biome lint --max-diagnostics=none "$@"
