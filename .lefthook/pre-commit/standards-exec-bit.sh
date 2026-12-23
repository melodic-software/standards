#!/bin/sh
# shellcheck shell=sh
src=$(printf '%s\n' "$0" | tr '\134' '/')
case "$src" in
  */info/lefthook-remotes/*) ;;
  *) exit 0 ;;
esac
[ "$#" -gt 0 ] || exit 0
git --literal-pathspecs grep --cached -q -a -G -e '^#!' -- "$@"
[ "$?" -ne 1 ] || exit 0
failed=0
for f in "$@"; do
  [ -f "$f" ] || continue
  mode=$(git -c core.quotePath=false ls-files --stage -- "$f" | awk 'NR==1 { print $1 }')
  [ "$mode" = "100644" ] || continue
  first_line=$(git show ":$f" 2>/dev/null | head -n 1 || true)
  case "$first_line" in
    '#!'*)
      printf '%s: has a shebang but git index mode is 100644; run: git update-index --chmod=+x -- "%s"\n' "$f" "$f" >&2
      failed=1
      ;;
    *) ;;
  esac
done
exit "$failed"
