#!/bin/sh
# shellcheck source=../../components/lefthook/lib/shared-hook.sh
. "${0%[\\/].lefthook[\\/]*}/components/lefthook/lib/shared-hook.sh" || exit 1
[ "$#" -gt 0 ] || exit 0
nl='
'
tab='	'
git_failed() {
  echo 'standards-exec-bit: git could not read the staged files, so no file mode was checked. Fix the git error above, then commit again. Not a fix: skipping this hook.' >&2
  exit 1
}
shebangs=$nl$({
  git --literal-pathspecs grep --cached -z -n -a -G --no-color --no-column -e '^#!' -- "$@"
  echo "exit $?"
} | tr '\0' ':')
case "$shebangs" in
  *"${nl}exit 0") ;;
  *"${nl}exit 1") exit 0 ;;
  *) git_failed ;;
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
entries=$({
  git --literal-pathspecs ls-files --stage -z -- "$@"
  echo "exit $?"
} | tr '\0' '\n')
case "$entries" in
  *"${nl}exit 0") ;;
  *) git_failed ;;
esac
failed=0
while IFS= read -r entry; do
  f=${entry#*"$tab"}
  case "$entry" in
    '100644 '*) [ -f "$f" ] || continue ;;
    *) continue ;;
  esac
  case "$f" in
    *"'"*) quoted=$(printf '%s\n' "$f" | sed "s/'/'\\\\''/g") ;;
    *) quoted=$f ;;
  esac
  printf "%s: has a shebang but git index mode is 100644. Fix: run \"chmod +x -- '%s' && git update-index --chmod=+x -- '%s'\", then commit. Not a fix: skipping this hook.\n" "$f" "$quoted" "$quoted" >&2
  failed=1
done <<EOF
$entries
EOF
exit "$failed"
