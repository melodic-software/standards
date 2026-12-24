#!/bin/sh
# shellcheck shell=sh
src=$(printf '%s\n' "$0" | tr '\134' '/')
case "$src" in
  */info/lefthook-remotes/*) ;;
  *) exit 0 ;;
esac
[ "$#" -gt 0 ] || exit 0
standards_root=${src%/.lefthook/pre-commit/*}
# shellcheck source=../../components/lefthook/lib/missing-tool.sh
. "$standards_root/components/lefthook/lib/missing-tool.sh" || exit 1
checks_require_tool yamllint 'uv tool install yamllint, or https://yamllint.readthedocs.io/en/stable/quickstart.html#installing-yamllint'
checks_require_tool node 'https://nodejs.org/en/download'
in_scope=$(mktemp) || exit 1
trap 'rm -f -- "$in_scope"' EXIT HUP INT TERM
node "$standards_root/components/lefthook/lib/static-analysis-scope.mjs" yamllint "$@" >"$in_scope" || exit 1
[ -s "$in_scope" ] || exit 0
xargs -0 yamllint --strict -f parsable --config-file "$standards_root/.yamllint.yaml" -- <"$in_scope"
