#!/bin/sh
# shellcheck source=../../components/lefthook/lib/shared-hook.sh
. "${0%[\\/].lefthook[\\/]*}/components/lefthook/lib/shared-hook.sh" || exit 1
[ "$#" -gt 0 ] || exit 0
checks_require_tool ruff 'uv tool install ruff, or https://docs.astral.sh/ruff/installation/'
# shellcheck source=../../components/lefthook/lib/ruff-config.sh
. "$standards_root/components/lefthook/lib/ruff-config.sh" || exit 1
shared_config=$(shared_ruff_config "$standards_root")
target_version=${shared_config:+$(requires_python_target_version)}
exec ruff format ${shared_config:+--config "$shared_config"} ${target_version:+--target-version "$target_version"} "$@"
