#!/bin/sh
src=$(printf '%s\n' "$0" | tr '\134' '/')
case "$src" in
  */info/lefthook-remotes/*) ;;
  *) exit 0 ;;
esac
exec bash "${src%/.lefthook/pre-push/*}/components/lefthook/lib/pre-push-preflight.sh" "$@"
