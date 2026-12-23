#!/bin/sh
# shellcheck shell=sh
src=$(printf '%s\n' "$0" | tr '\134' '/')
case "$src" in
  */info/lefthook-remotes/*) ;;
  *) exit 0 ;;
esac
[ "$#" -gt 0 ] || exit 0
command -v actionlint >/dev/null 2>&1 || {
  echo 'standards-actionlint: actionlint is not on PATH. Install it: https://github.com/kjanat/actionlint/releases (rhysd/actionlint rejects syntax that our workflows use)' >&2
  exit 1
}
# https://github.com/rhysd/actionlint/issues/763
if [ -f .github/actionlint.yaml ] || [ -f .github/actionlint.yml ]; then
  exec actionlint -oneline -shellcheck= -pyflakes= -- "$@"
fi
exec actionlint -oneline -shellcheck= -pyflakes= -config-file "${src%/*}/../../.github/actionlint.yaml" -- "$@"
