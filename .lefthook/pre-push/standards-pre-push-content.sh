#!/bin/sh
src=$0
case "$src" in
  *\\*) src=$(printf '%s\n' "$src" | tr '\134' '/') ;;
  *) ;;
esac
case "$src" in
  */info/lefthook-remotes/*) [ ! -e ".lefthook/pre-push/${src##*/}" ] || exit 0 ;;
  # Why: lefthook runs a repository's own copy first, and only that one gets the pushed ranges.
  *) src=$(git rev-parse --path-format=absolute --git-path info/lefthook-remotes)/standards-main/.lefthook/pre-push/${src##*/} ;;
esac
export CHECKS_UNSKIPPABLE=1
exec sh "${src%/*}/../../components/lefthook/guardrails/pre-push-content.sh" "$@"
