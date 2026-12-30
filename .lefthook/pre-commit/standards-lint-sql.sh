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
checks_require_tool sqruff 'the version that https://github.com/melodic-software/ci-workflows/blob/main/.github/actions/check-static-analysis/install-sqruff.sh installs, from https://github.com/quarylabs/sqruff/releases'
# shellcheck source=../../components/lefthook/lib/tool-scope.sh
. "$standards_root/components/lefthook/lib/tool-scope.sh" || exit 1
select_files_in_scope sqruff "$@"
ignore_user_config
xargs -0 sqruff --nocolor --config "$standards_root/components/lefthook/sqruff.cfg" lint --format human -- <"$in_scope"
