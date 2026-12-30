#!/bin/sh
# shellcheck source=../../components/lefthook/lib/shared-hook.sh
. "${0%[\\/].lefthook[\\/]*}/components/lefthook/lib/shared-hook.sh" || exit 1
[ "$#" -gt 0 ] || exit 0
checks_require_tool yamllint 'uv tool install yamllint, or https://yamllint.readthedocs.io/en/stable/quickstart.html#installing-yamllint'
# shellcheck source=../../components/lefthook/lib/tool-scope.sh
. "$standards_root/components/lefthook/lib/tool-scope.sh" || exit 1
select_files_in_scope yamllint "$@"
xargs -0 yamllint --strict -f parsable --config-file "$standards_root/.yamllint.yaml" -- <"$in_scope"
