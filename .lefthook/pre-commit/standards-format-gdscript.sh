#!/bin/sh
# shellcheck source=../../components/lefthook/lib/shared-hook.sh
. "${0%[\\/].lefthook[\\/]*}/components/lefthook/lib/shared-hook.sh" || exit 1
[ "$#" -gt 0 ] || exit 0
checks_require_tool gdformat 'uv tool install gdtoolkit, with the version that https://github.com/melodic-software/standards/blob/main/components/cloud-environment/setup.sh sets'
# shellcheck source=../../components/lefthook/lib/tool-scope.sh
. "$standards_root/components/lefthook/lib/tool-scope.sh" || exit 1
select_files_in_scope gdscript "$@"
# shellcheck source=../../components/lefthook/lib/gdtoolkit-guard.sh
. "$standards_root/components/lefthook/lib/gdtoolkit-guard.sh" || exit 1
refuse_gdtoolkit_configs "$@"
xargs -0 gdformat --check <"$in_scope"
