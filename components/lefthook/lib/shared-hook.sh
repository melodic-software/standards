# shellcheck shell=sh

src=$0
# Why: a process start takes about 25 ms on Windows, and every hook job runs these lines.
while :; do
  case "$src" in
    *\\*) src=${src%%\\*}/${src#*\\} ;;
    *) break ;;
  esac
done
standards_root=${src%/.lefthook/*}
case "$src" in
  */info/lefthook-remotes/*/.lefthook/pre-push/*) [ ! -e ".lefthook/pre-push/${src##*/}" ] || exit 0 ;;
  */info/lefthook-remotes/*) ;;
  # Why: lefthook runs a repository's own copy first, and only that one gets the pushed ranges.
  */.lefthook/pre-push/*) standards_root=$(git rev-parse --path-format=absolute --git-path info/lefthook-remotes)/standards-main ;;
  *) exit 0 ;;
esac
# shellcheck source=missing-tool.sh
. "$standards_root/components/lefthook/lib/missing-tool.sh" || exit 1
