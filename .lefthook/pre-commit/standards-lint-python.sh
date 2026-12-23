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
fix_command='ruff check --fix'
if [ ! -f ruff.toml ] && [ ! -f .ruff.toml ] && { [ ! -f pyproject.toml ] || ! grep -qE '^\[tool\.ruff(\]|\.)' pyproject.toml; }; then
  set -- --config "$standards_root/ruff.toml" "$@"
  fix_command="$fix_command --config \"$standards_root/ruff.toml\""
fi
ruff check --extend-select C901,PLR0913 "$@"
status=$?
if [ "$status" -eq 1 ]; then
  cat >&2 <<EOT
standards-lint-python: fix the code at each file, line and rule above. "ruff rule <rule>", with the rule as printed above, explains it and gives its code, such as F401.
Ruff can repair each finding marked [*]: $fix_command <file>
EOT
  cat >&2 <<'EOT'
Too complex (C901): move one cohesive step into its own function. Too many arguments (PLR0913): group arguments that travel together into one type.
For C901 and PLR0913, raising a limit, adding an exclusion or adding a noqa comment is not a fix.
Subprocess call (S603): use a fixed command, or check outside input before the call. Ruff cannot see that check, so once the call is safe, on the reported line add "# noqa: S603  # false-positive: <why the command is safe>".
Any other rule: change the code. Only where the rule is wrong about the reported line, add there "# noqa: <code>  # false-positive: <why>".
A noqa comment without a true reason, or an exclusion, is not a fix.
EOT
fi
exit "$status"
