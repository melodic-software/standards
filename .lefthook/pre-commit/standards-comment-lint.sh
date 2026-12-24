#!/bin/sh
# shellcheck shell=sh
case "$0" in
  *[\\/]info[\\/]lefthook-remotes[\\/]*) ;;
  *) exit 0 ;;
esac
exec sh "${0%[\\/]*}/../../components/lefthook/comment-lint/comment-lint.sh" "$@"
