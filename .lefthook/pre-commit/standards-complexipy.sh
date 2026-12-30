#!/bin/sh
# shellcheck source=../../components/lefthook/lib/shared-hook.sh
. "${0%[\\/].lefthook[\\/]*}/components/lefthook/lib/shared-hook.sh" || exit 1
[ "$#" -gt 0 ] || exit 0
checks_require_tool complexipy 'uv tool install complexipy, with the version that https://github.com/melodic-software/ci-workflows/blob/main/.github/actions/check-static-analysis/tools/complexipy.mjs pins'
# shellcheck source=../../components/lefthook/lib/tool-scope.sh
. "$standards_root/components/lefthook/lib/tool-scope.sh" || exit 1
select_files_in_scope complexipy "$@"
set --
# Why: without a commit to compare with, complexipy finds no changed function and passes.
if git rev-parse -q --verify HEAD >/dev/null; then set -- --diff HEAD --staged; fi
xargs -0 complexipy --config "$standards_root/components/complexipy/complexipy.toml" --cache-dir "$scratch/cache" --failed --plain "$@" -- <"$in_scope"
