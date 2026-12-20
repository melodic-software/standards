#!/bin/sh
# shellcheck shell=sh
src=$(printf '%s\n' "$0" | tr '\134' '/')
case "$src" in
  */info/lefthook-remotes/*) ;;
  *) exit 0 ;;
esac
[ "$#" -gt 0 ] || exit 0
if git rev-parse -q --verify MERGE_HEAD >/dev/null 2>&1; then
  changed=$(git -c core.quotePath=false diff --cached --name-only --diff-filter=ACMR MERGE_HEAD -- "$@")
  [ -n "$changed" ] || exit 0
  set --
  while IFS= read -r line; do
    if [ -n "$line" ]; then
      set -- "$@" "$line"
    fi
  done <<EOF
$changed
EOF
  [ "$#" -gt 0 ] || exit 0
fi
command -v shellcheck >/dev/null 2>&1 || {
  echo 'standards-lint-shell: shellcheck is not on PATH. Install it: https://github.com/koalaman/shellcheck#installing' >&2
  exit 1
}
if [ -f .shellcheckrc ] || [ -f shellcheckrc ]; then
  exec shellcheck -x -f gcc -- "$@"
fi
exec shellcheck -x -f gcc --rcfile "${src%/*}/../../.shellcheckrc" -- "$@"
