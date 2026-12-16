#!/bin/sh
# shellcheck shell=sh
src=$(printf '%s\n' "$0" | tr '\134' '/')
case "$src" in
  */info/lefthook-remotes/*) ;;
  *) exit 0 ;;
esac
[ "$#" -gt 0 ] || exit 0
command -v typos >/dev/null 2>&1 || {
  echo 'standards-typos: typos is not on PATH. Install it: https://github.com/crate-ci/typos#install' >&2
  exit 1
}
std_cfg="${src%/*}/../../_typos.toml"
if [ -f _typos.toml ]; then
  exec typos --config "$std_cfg" --config _typos.toml "$@"
elif [ -f .typos.toml ]; then
  exec typos --config "$std_cfg" --config .typos.toml "$@"
fi
exec typos --config "$std_cfg" "$@"
