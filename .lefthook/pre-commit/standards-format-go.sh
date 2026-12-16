#!/bin/sh
# shellcheck shell=sh
src=$(printf '%s\n' "$0" | tr '\134' '/')
case "$src" in
  */info/lefthook-remotes/*) ;;
  *) exit 0 ;;
esac
[ "$#" -gt 0 ] || exit 0
command -v gofmt >/dev/null 2>&1 || {
  echo 'standards-format-go: gofmt is not on PATH. Install Go: https://go.dev/dl/' >&2
  exit 1
}
exec gofmt -w "$@"
