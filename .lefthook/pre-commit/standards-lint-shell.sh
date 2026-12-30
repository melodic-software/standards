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
# shellcheck source=../../components/lefthook/lib/shell-files.sh
. "$standards_root/components/lefthook/lib/shell-files.sh" || exit 1
# shellcheck source=../../components/lefthook/lib/shellcheck-run.sh
. "$standards_root/components/lefthook/lib/shellcheck-run.sh" || exit 1
for f in "$@"; do
  shift
  if is_shell_file "$f"; then set -- "$@" "$f"; fi
done
[ "$#" -gt 0 ] || exit 0
checks_require_tool shellcheck 'https://github.com/koalaman/shellcheck#installing'
rcfile=$(shellcheck_resolve_rcfile "${src%/*}/../..")

tmp=
SHELLCHECK_SOURCE_TREE=
trap 'rm -rf -- ${tmp:+"$tmp"} ${SHELLCHECK_SOURCE_TREE:+"$SHELLCHECK_SOURCE_TREE"}' EXIT HUP INT TERM
shellcheck_prepare_sources standards-lint-shell "$@" || exit 1

if git rev-parse -q --verify MERGE_HEAD >/dev/null 2>&1; then
  tmp=$(mktemp) || exit 1
  git diff --cached --name-only -z --diff-filter=ACMR MERGE_HEAD -- "$@" >"$tmp" || exit "$?"
  [ -s "$tmp" ] || exit 0
  shellcheck_run_parallel quick "$rcfile" "$SHELLCHECK_SOURCE_TREE" <"$tmp"
  exit "$?"
fi
printf '%s\0' "$@" | shellcheck_run_parallel quick "$rcfile" "$SHELLCHECK_SOURCE_TREE"
