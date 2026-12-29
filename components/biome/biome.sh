#!/bin/sh
standards_root=$(cd -- "$(dirname -- "$0")/../.." && pwd) || exit 1
# shellcheck source=../lefthook/lib/missing-tool.sh
. "$standards_root/components/lefthook/lib/missing-tool.sh" || exit 1
# shellcheck source=../lefthook/lib/repository-root.sh
. "$standards_root/components/lefthook/lib/repository-root.sh" || exit 1
# shellcheck source=../lefthook/lib/biome-hook.sh
. "$standards_root/components/lefthook/lib/biome-hook.sh" || exit 1

checks_missing_tool() {
  echo "biome.sh: $1 is missing, so nothing was checked. Fix: install it ($2) and run the command again. Not a fix: leaving this check out." >&2
  exit 1
}

require_repository_root biome.sh 'a biome.json or automation.json'
prepare_biome biome.sh "$standards_root" worktree
refuse_unpinned_biome
if [ -n "$layered_config" ]; then
  hook_config=$repository_root/$layered_config
  layered_config=$layered_config_dir/with-complexity.json
  printf '{ "root": true, "extends": ["%s", "%s"] }\n' \
    "$hook_config" "$standards_root/components/biome/biome-complexity.json" >"$layered_config" || exit 1
fi
run_biome "$@"
