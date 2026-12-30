#!/bin/sh
# shellcheck source=../../components/lefthook/lib/shared-hook.sh
. "${0%[\\/].lefthook[\\/]*}/components/lefthook/lib/shared-hook.sh" || exit 1
[ "$#" -gt 0 ] || exit 0

# shellcheck source=../../components/lefthook/lib/biome-hook.sh
. "$standards_root/components/lefthook/lib/biome-hook.sh" || exit 1

if [ "${HOOK_BIOME_COMPLEXITY_ENABLED:-}" = "false" ] && [ "${HOOK_BIOME_COMPLEXITY_DISABLED:-false}" != "true" ]; then
  echo "standards-lint-js: HOOK_BIOME_COMPLEXITY_ENABLED=false is deprecated; use HOOK_BIOME_COMPLEXITY_DISABLED=true instead." >&2
  export HOOK_BIOME_COMPLEXITY_DISABLED=true
fi

run_biome_step "$standards_root" standards-lint-js lint lint --max-diagnostics=none "$@"
