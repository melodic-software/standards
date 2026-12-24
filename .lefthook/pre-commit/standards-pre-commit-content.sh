#!/bin/sh
# shellcheck shell=sh
case "$0" in
  *[\\/]info[\\/]lefthook-remotes[\\/]*) ;;
  *) exit 0 ;;
esac
export CHECKS_UNSKIPPABLE=1
exec sh "${0%[\\/]*}/../../components/lefthook/guardrails/pre-commit-content.sh" "$@"
