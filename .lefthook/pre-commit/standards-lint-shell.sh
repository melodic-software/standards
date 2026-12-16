#!/bin/sh
# shellcheck shell=sh
src=$(printf '%s\n' "$0" | tr '\134' '/')
case "$src" in
  */info/lefthook-remotes/*) ;;
  *) exit 0 ;;
esac
[ "$#" -gt 0 ] || exit 0
command -v shellcheck >/dev/null 2>&1 || {
  echo 'standards-lint-shell: shellcheck is not on PATH. Install it: https://github.com/koalaman/shellcheck#installing' >&2
  exit 1
}
if [ -f .shellcheckrc ] || [ -f shellcheckrc ]; then
  exec shellcheck -x -f gcc -- "$@"
fi
exec shellcheck -x -f gcc --rcfile "${src%/*}/../../.shellcheckrc" -- "$@"
