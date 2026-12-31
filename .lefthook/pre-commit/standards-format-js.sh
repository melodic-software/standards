#!/bin/sh
# shellcheck source=../../components/lefthook/lib/shared-hook.sh
. "${0%[\\/].lefthook[\\/]*}/components/lefthook/lib/shared-hook.sh" || exit 1
[ "$#" -gt 0 ] || exit 0

# shellcheck source=../../components/lefthook/lib/biome-hook.sh
. "$standards_root/components/lefthook/lib/biome-hook.sh" || exit 1

run_biome_step "$standards_root" standards-format-js format check --write --linter-enabled=false "$@"
