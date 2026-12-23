#!/bin/sh
# shellcheck shell=sh
src=$(printf '%s\n' "$0" | tr '\134' '/')
case "$src" in
  */info/lefthook-remotes/*) ;;
  *) exit 0 ;;
esac
[ "$#" -gt 0 ] || exit 0
standards_root=${src%/.lefthook/pre-commit/*}
# shellcheck source=../../components/lefthook/lib/missing-tool.sh
. "$standards_root/components/lefthook/lib/missing-tool.sh" || exit 1
checks_require_tool ruff 'uv tool install ruff, or https://docs.astral.sh/ruff/installation/'
if [ -f ruff.toml ] || [ -f .ruff.toml ] || { [ -f pyproject.toml ] && grep -qE '^\[tool\.ruff(\]|\.)' pyproject.toml; }; then
  exec ruff format "$@"
fi
exec ruff format --config "${src%/*}/../../ruff.toml" "$@"
