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
    echo 'standards-exec-bit: git could not read the staged files, so no file mode was checked. Fix the git error above, then commit again.' >&2
    exit 1
    ;;
esac
for f in "$@"; do
  shift
  case "$shebangs" in
    *"$nl$f:1:#!"*) if [ -f "$f" ]; then set -- "$@" "$f"; fi ;;
    *) ;;
  esac
done
[ "$#" -gt 0 ] || exit 0
entries=$nl$(git --literal-pathspecs ls-files --stage -z -- "$@" | tr '\0' '\n')$nl
failed=0
for f in "$@"; do
  before=${entries%%"$tab$f$nl"*}
  case "${before##*"$nl"}" in
    '100644 '*)
      printf '%s: has a shebang but git index mode is 100644; run: git update-index --chmod=+x -- "%s"\n' "$f" "$f" >&2
      failed=1
      ;;
    *) ;;
  esac
done
exit "$failed"
