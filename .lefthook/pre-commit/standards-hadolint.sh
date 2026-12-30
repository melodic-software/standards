#!/bin/sh
# shellcheck source=../../components/lefthook/lib/shared-hook.sh
. "${0%[\\/].lefthook[\\/]*}/components/lefthook/lib/shared-hook.sh" || exit 1
[ "$#" -gt 0 ] || exit 0
checks_require_tool hadolint 'brew install hadolint, winget install hadolint.hadolint, or the binary from https://github.com/hadolint/hadolint/releases/latest' 'the Dockerfile lint'
# shellcheck source=../../components/lefthook/lib/tool-scope.sh
. "$standards_root/components/lefthook/lib/tool-scope.sh" || exit 1
select_files_in_scope hadolint "$@"
xargs -0 hadolint --failure-threshold style --config "$standards_root/.hadolint.yaml" -- <"$in_scope"
