#!/bin/sh
# shellcheck source=../../components/lefthook/lib/shared-hook.sh
. "${0%[\\/].lefthook[\\/]*}/components/lefthook/lib/shared-hook.sh" || exit 1
[ "$#" -gt 0 ] || exit 0
checks_require_tool ty 'uv tool install ty, or https://docs.astral.sh/ty/installation/'
checks_require_tool node 'https://nodejs.org/en/download'
exec node "$standards_root/components/lefthook/lib/ty-staged.mjs" "$@"
