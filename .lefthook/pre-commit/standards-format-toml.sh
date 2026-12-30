#!/bin/sh
# shellcheck source=../../components/lefthook/lib/shared-hook.sh
. "${0%[\\/].lefthook[\\/]*}/components/lefthook/lib/shared-hook.sh" || exit 1
[ "$#" -gt 0 ] || exit 0
checks_require_tool tombi 'uv tool install tombi, with the version that https://github.com/melodic-software/ci-workflows/blob/main/.github/actions/check-static-analysis/tools/tombi.mjs pins'
# shellcheck source=../../components/lefthook/lib/tool-scope.sh
. "$standards_root/components/lefthook/lib/tool-scope.sh" || exit 1
select_files_in_scope tombi "$@"
ignore_user_config
xargs -0 tombi format --quiet --offline --no-cache -- <"$in_scope"
