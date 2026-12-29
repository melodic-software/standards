#!/bin/sh
src=$(printf '%s\n' "$0" | tr '\134' '/')
case "$src" in
  */info/lefthook-remotes/*) ;;
  # Why: lefthook runs both copies as one job, and only this first one gets the pushed ranges.
  *) src=$(git rev-parse --path-format=absolute --git-path info/lefthook-remotes)/standards-main/.lefthook/pre-push/${src##*/} ;;
esac
exec sh "${src%/*}/../../components/lefthook/guardrails/pre-push-identity.sh" "$@"
