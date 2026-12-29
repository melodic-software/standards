#!/bin/sh
src=$(printf '%s\n' "$0" | tr '\134' '/')
case "$src" in
  */info/lefthook-remotes/*) [ ! -e ".lefthook/pre-push/${src##*/}" ] || exit 0 ;;
  # Why: lefthook runs a repository's own copy first, and only that one gets the pushed ranges.
  *) src=$(git rev-parse --path-format=absolute --git-path info/lefthook-remotes)/standards-main/.lefthook/pre-push/${src##*/} ;;
esac
exec bash "${src%/.lefthook/pre-push/*}/components/lefthook/lib/pre-push-preflight.sh" "$@"
