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
checks_require_tool tombi 'uv tool install tombi, with the version that https://github.com/melodic-software/ci-workflows/blob/main/.github/actions/check-static-analysis/tools/tombi.mjs pins'
# shellcheck source=../../components/lefthook/lib/tool-scope.sh
. "$standards_root/components/lefthook/lib/tool-scope.sh" || exit 1
select_files_in_scope tombi "$@"
ignore_user_config
report=$scratch/report
TOMBI_CONFIG_FILES='tombi.toml .tombi.toml .config/tombi.toml pyproject.toml'

set -- tombi lint --offline --no-cache --diagnostics-format github
status=0
xargs -0 "$@" -- <"$in_scope" >"$report" 2>&1 || status=1
for config in $TOMBI_CONFIG_FILES; do
  tr '\0' '\n' <"$in_scope" | grep -qxF "$config" || continue
  "$@" --stdin-filename "$config" - <"./$config" >>"$report" 2>&1 || status=1
done
findings=$(sed -nE 's/^::(error|warning) +file=[^:]*::(.+)$/\2/p' "$report" | sort -u)
if [ -n "$findings" ]; then
  printf '%s\n' "$findings" >&2
  exit 1
fi
[ "$status" -eq 0 ] || cat -- "$report" >&2
exit "$status"
