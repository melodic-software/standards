#!/bin/sh
# shellcheck shell=sh
src=$(printf '%s\n' "$0" | tr '\134' '/')
case "$src" in
  */info/lefthook-remotes/*) ;;
  *) exit 0 ;;
esac
export CHECKS_UNSKIPPABLE=1
exec sh "${src%/*}/../../components/lefthook/guardrails/pre-commit-content.sh" "$@"
