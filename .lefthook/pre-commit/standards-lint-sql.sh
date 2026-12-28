#!/bin/sh
src=$(printf '%s\n' "$0" | tr '\134' '/')
case "$src" in
  */info/lefthook-remotes/*) ;;
  *) exit 0 ;;
esac
[ "$#" -gt 0 ] || exit 0
standards_root=${src%/.lefthook/pre-commit/*}
# shellcheck source=../../components/lefthook/lib/missing-tool.sh
. "$standards_root/components/lefthook/lib/missing-tool.sh" || exit 1
checks_require_tool sqruff 'the version that https://github.com/melodic-software/ci-workflows/blob/main/.github/actions/check-estate-extras/action.yml pins, from https://github.com/quarylabs/sqruff/releases'
# shellcheck source=../../components/lefthook/lib/tool-scope.sh
. "$standards_root/components/lefthook/lib/tool-scope.sh" || exit 1
make_scratch
ignore_user_config
sqruff --nocolor lint --format human -- "$@" && exit 0
cat >&2 <<'EOT'
WARNING: sqruff reports the SQL findings above. They do not stop the commit, because CI reports them as warnings too.
Fix: run "sqruff fix <file>" and correct by hand what it leaves. If the file is not in the ANSI dialect, first set it in a .sqruff file at the repository root: [sqruff], then dialect = <name>. Not a fix: a noqa comment, or switching a rule off.
EOT
