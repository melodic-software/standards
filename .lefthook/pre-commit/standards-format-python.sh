#!/bin/sh
# shellcheck shell=sh
src=$(printf '%s\n' "$0" | tr '\134' '/')
case "$src" in
  */info/lefthook-remotes/*) ;;
  *) exit 0 ;;
esac
[ "$#" -gt 0 ] || exit 0
command -v ruff >/dev/null 2>&1 || {
  echo 'standards-format-python: ruff is not on PATH. Install it: https://docs.astral.sh/ruff/installation/' >&2
  exit 1
}
if [ -f ruff.toml ] || [ -f .ruff.toml ] || { [ -f pyproject.toml ] && grep -qE '^\[tool\.ruff(\]|\.)' pyproject.toml; }; then
  exec ruff format "$@"
fi
exec ruff format --config "${src%/*}/../../ruff.toml" "$@"
