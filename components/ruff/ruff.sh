#!/bin/sh
standards_root=$(cd -- "$(dirname -- "$0")/../.." && pwd) || exit 1
# shellcheck source=../lefthook/lib/ruff-config.sh
. "$standards_root/components/lefthook/lib/ruff-config.sh" || exit 1
# shellcheck source=../lefthook/lib/repository-root.sh
. "$standards_root/components/lefthook/lib/repository-root.sh" || exit 1

require_repository_root ruff.sh 'a Ruff configuration or pyproject.toml'

subcommand=$1
shift
shared_config=$(shared_ruff_config "$standards_root")
target_version=${shared_config:+$(requires_python_target_version)}
exec ruff "$subcommand" ${shared_config:+--config "$shared_config"} ${target_version:+--target-version "$target_version"} "$@"
