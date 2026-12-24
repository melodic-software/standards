#!/bin/sh
standards_root=$(cd -- "$(dirname -- "$0")/../.." && pwd) || exit 1
# shellcheck source=../lefthook/lib/missing-tool.sh
. "$standards_root/components/lefthook/lib/missing-tool.sh" || exit 1
# shellcheck source=../lefthook/lib/biome-hook.sh
. "$standards_root/components/lefthook/lib/biome-hook.sh" || exit 1

prepare_biome biome.sh "$standards_root"
if [ -n "$layered_config" ]; then
  hook_config=$repository_root/$layered_config
  layered_config=$layered_config_dir/with-complexity.json
  printf '{ "root": true, "extends": ["%s", "%s"] }\n' \
    "$hook_config" "$standards_root/components/biome/biome-complexity.json" >"$layered_config" || exit 1
fi
run_biome "$@"
