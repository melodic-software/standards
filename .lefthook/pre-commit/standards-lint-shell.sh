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
if git rev-parse -q --verify MERGE_HEAD >/dev/null 2>&1; then
  tmp=$(mktemp) || exit 1
  trap 'rm -f -- "$tmp"' EXIT HUP INT TERM
  git diff --cached --name-only -z --diff-filter=ACMR MERGE_HEAD -- "$@" >"$tmp" || exit "$?"
  [ -s "$tmp" ] || exit 0
  if [ -f .shellcheckrc ] || [ -f shellcheckrc ]; then
    xargs -0 shellcheck -x -f gcc -- <"$tmp"
  else
    xargs -0 shellcheck -x -f gcc --rcfile "${src%/*}/../../.shellcheckrc" -- <"$tmp"
  fi
  exit "$?"
fi
if [ -f .shellcheckrc ] || [ -f shellcheckrc ]; then
  exec shellcheck -x -f gcc -- "$@"
fi
exec shellcheck -x -f gcc --rcfile "${src%/*}/../../.shellcheckrc" -- "$@"
