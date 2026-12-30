#!/bin/sh
# shellcheck source=../../components/lefthook/lib/shared-hook.sh
. "${0%[\\/].lefthook[\\/]*}/components/lefthook/lib/shared-hook.sh" || exit 1
export CHECKS_UNSKIPPABLE=1
exec sh "$standards_root/components/lefthook/worktree/pre-commit-worktree-guard.sh" "$@"
