#!/bin/sh
# shellcheck source=../../components/lefthook/lib/shared-hook.sh
. "${0%[\\/].lefthook[\\/]*}/components/lefthook/lib/shared-hook.sh" || exit 1
[ "$#" -gt 0 ] || exit 0
checks_require_tool node 'https://nodejs.org/en/download'
checks_require_tool pwsh 'https://learn.microsoft.com/powershell/scripting/install/install-powershell'
node "$standards_root/components/lefthook/lib/psscriptanalyzer-staged.mjs" "$@"
status=$?
analyzer_missing_status=3
[ "$status" -ne "$analyzer_missing_status" ] ||
  checks_missing_tool PSScriptAnalyzer 'pwsh -NoProfile -Command "Install-PSResource PSScriptAnalyzer -TrustRepository"'
exit "$status"
