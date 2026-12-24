#!/bin/sh
# shellcheck shell=sh
case "$0" in
  *[\\/]info[\\/]lefthook-remotes[\\/]*) ;;
  *) exit 0 ;;
esac
[ "$#" -gt 0 ] || exit 0
nl='
'
tab='	'
shebangs=$nl$({
  git --literal-pathspecs grep --cached -z -n -a -G --no-color --no-column -e '^#!' -- "$@"
  echo "exit $?"
} | tr '\0' ':')
case "$shebangs" in
  *"${nl}exit 0") ;;
  *"${nl}exit 1") exit 0 ;;
  *)
    echo 'standards-exec-bit: git could not search the staged files, so no file mode was checked. Fix the git error above, then commit again. Not a fix: skipping this hook.' >&2
    exit 1
    ;;
esac
set --
while IFS= read -r match; do
  case "$match" in
    *':1:#!'*) set -- "$@" "${match%%':1:#!'*}" ;;
    *) ;;
  esac
done <<EOF
$shebangs
EOF
[ "$#" -gt 0 ] || exit 0
entries=$(git --literal-pathspecs ls-files --stage -z -- "$@" | tr '\0' '\n')
failed=0
while IFS= read -r entry; do
  f=${entry#*"$tab"}
  case "$entry" in
    '100644 '*) [ -f "$f" ] || continue ;;
    *) continue ;;
  esac
  printf '%s: has a shebang but git index mode is 100644; run: git update-index --chmod=+x -- "%s"\n' "$f" "$f" >&2
  failed=1
done <<EOF
$entries
EOF
exit "$failed"
