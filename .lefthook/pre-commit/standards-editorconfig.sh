#!/bin/sh
# shellcheck shell=sh
src=$(printf '%s\n' "$0" | tr '\134' '/')
case "$src" in
  */info/lefthook-remotes/*) ;;
  *) exit 0 ;;
esac
ec_bin=""
for candidate in editorconfig-checker ec ec-windows-amd64; do
  if command -v "$candidate" >/dev/null 2>&1; then
    ec_bin="$candidate"
    break
  fi
done
[ -n "$ec_bin" ] || {
  echo 'standards-editorconfig: editorconfig-checker (or ec / ec-windows-amd64) is not on PATH. Install it: https://github.com/editorconfig-checker/editorconfig-checker#installation' >&2
  exit 1
}
# editorconfig-checker reads one config: the repository's own replaces this one whole.
# https://github.com/editorconfig-checker/editorconfig-checker#configuration
if [ -f .editorconfig-checker.json ]; then
  exec "$ec_bin" -config .editorconfig-checker.json "$@"
fi
exec "$ec_bin" -config "${src%/*}/../../.editorconfig-checker.json" "$@"
