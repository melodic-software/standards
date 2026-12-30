#!/bin/sh
src=$0
case "$src" in
  *\\*) src=$(printf '%s\n' "$src" | tr '\134' '/') ;;
  *) ;;
esac
case "$src" in
  */info/lefthook-remotes/*) ;;
  *) exit 0 ;;
esac
[ "$#" -gt 0 ] || exit 0
standards_root=${src%/.lefthook/pre-commit/*}
# shellcheck source=../../components/lefthook/lib/missing-tool.sh
. "$standards_root/components/lefthook/lib/missing-tool.sh" || exit 1
checks_require_tool node 'https://nodejs.org/en/download'
checks_require_tool pwsh 'https://learn.microsoft.com/powershell/scripting/install/install-powershell'
node "$standards_root/components/lefthook/lib/psscriptanalyzer-staged.mjs" "$@"
status=$?
analyzer_missing_status=3
[ "$status" -ne "$analyzer_missing_status" ] ||
  checks_missing_tool PSScriptAnalyzer 'pwsh -NoProfile -Command "Install-PSResource PSScriptAnalyzer -TrustRepository"'
exit "$status"
