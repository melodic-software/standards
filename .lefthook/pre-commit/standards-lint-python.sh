#!/bin/sh
# shellcheck shell=sh
src=$(printf '%s\n' "$0" | tr '\134' '/')
case "$src" in
  */info/lefthook-remotes/*) ;;
  *) exit 0 ;;
esac
[ "$#" -gt 0 ] || exit 0
command -v ruff >/dev/null 2>&1 || {
  echo 'standards-lint-python: ruff is not on PATH. Install it: https://docs.astral.sh/ruff/installation/' >&2
  exit 1
}
if [ ! -f ruff.toml ] && [ ! -f .ruff.toml ] && { [ ! -f pyproject.toml ] || ! grep -qE '^\[tool\.ruff(\]|\.)' pyproject.toml; }; then
  set -- --config "${src%/*}/../../ruff.toml" "$@"
fi
ruff check --extend-select C901,PLR0913 "$@"
status=$?
if [ "$status" -eq 1 ]; then
  cat >&2 <<'EOT'
standards-lint-python: fix the code at each file, line and rule above. "ruff rule <rule>" explains a rule.
Too complex (C901): move one cohesive step into its own function. Too many arguments (PLR0913): group arguments that travel together into one type.
Raising a limit, adding an exclusion or adding a noqa comment is not a fix.
EOT
fi
exit "$status"
