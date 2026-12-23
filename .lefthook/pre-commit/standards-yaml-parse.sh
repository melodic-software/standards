#!/bin/sh
# shellcheck shell=sh
src=$(printf '%s\n' "$0" | tr '\134' '/')
case "$src" in
  */info/lefthook-remotes/*) ;;
  *) exit 0 ;;
esac
[ "$#" -gt 0 ] || exit 0
for f in "$@"; do
  shift
  case "$f" in
    *.yml | *.yaml) ;;
    *) continue ;;
  esac
  if [ -f "$f" ]; then set -- "$@" "$f"; fi
done
[ "$#" -gt 0 ] || exit 0
standards_root=${src%/.lefthook/pre-commit/*}
# shellcheck source=../../components/lefthook/lib/missing-tool.sh
. "$standards_root/components/lefthook/lib/missing-tool.sh" || exit 1
checks_require_tool yq 'go install github.com/mikefarah/yq/v4@latest, or https://github.com/mikefarah/yq#install'
yq '.' "$@" >/dev/null 2>&1 && exit 0
status=0
for f in "$@"; do
  if ! out=$(yq '.' "$f" 2>&1 >/dev/null); then
    printf '%s\n' "$out" >&2
    status=1
  fi
done
exit "$status"
