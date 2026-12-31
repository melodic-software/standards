#!/bin/sh
# shellcheck source=../../components/lefthook/lib/shared-hook.sh
. "${0%[\\/].lefthook[\\/]*}/components/lefthook/lib/shared-hook.sh" || exit 1
[ "$#" -gt 0 ] || exit 0
checks_require_tool tombi 'uv tool install tombi, with the version that https://github.com/melodic-software/ci-workflows/blob/main/.github/actions/check-static-analysis/tools/tombi.mjs pins'
# shellcheck source=../../components/lefthook/lib/tool-scope.sh
. "$standards_root/components/lefthook/lib/tool-scope.sh" || exit 1
select_files_in_scope tombi "$@"
ignore_user_config
if [ -f "$standards_root/components/tombi/tombi.toml" ]; then
  mkdir -p "$XDG_CONFIG_HOME/tombi"
  cp "$standards_root/components/tombi/tombi.toml" "$XDG_CONFIG_HOME/tombi/config.toml"
  cp -R "$standards_root/components/tombi/schemas" "$XDG_CONFIG_HOME/tombi/schemas"
fi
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
