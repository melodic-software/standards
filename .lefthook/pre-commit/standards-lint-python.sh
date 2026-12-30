#!/bin/sh
src=$0
case "$src" in
  *\\*) src=$(printf '%s\n' "$src" | tr '\134' '/') ;;
  *) ;;
esac
case "$src" in
  */info/lefthook-remotes/*) ;;
  *) exit 0 ;;
esac
[ "$#" -gt 0 ] || exit 0
standards_root=${src%/.lefthook/pre-commit/*}
# shellcheck source=../../components/lefthook/lib/missing-tool.sh
. "$standards_root/components/lefthook/lib/missing-tool.sh" || exit 1
checks_require_tool ruff 'uv tool install ruff, or https://docs.astral.sh/ruff/installation/'
# shellcheck source=../../components/lefthook/lib/ruff-config.sh
. "$standards_root/components/lefthook/lib/ruff-config.sh" || exit 1
shared_config=$(shared_ruff_config "$standards_root")
target_version=${shared_config:+$(requires_python_target_version)}
set -- ${shared_config:+--config "$shared_config"} ${target_version:+--target-version "$target_version"} "$@"
fix_command="ruff check --fix${shared_config:+ --config \"$shared_config\"}${target_version:+ --target-version $target_version}"
ruff check --extend-select C901,PLR0913 "$@"
status=$?
if [ "$status" -eq 1 ]; then
  cat >&2 <<EOT
standards-lint-python: fix the code at each file, line and rule above. "ruff rule <rule>", with the rule as printed above, explains it and gives its code, such as F401.
Ruff can repair each finding marked [*]: $fix_command <file>
EOT
  cat >&2 <<'EOT'
Too complex (C901): move one cohesive step into its own function. Too many arguments (PLR0913): group arguments that travel together into one type.
Too many branches (PLR0912): move a group of branches into its own function, or replace a chain of equal tests with a lookup table. Too deep nesting (PLR1702): return early, or move the inner block into its own function.
For C901, PLR0912, PLR0913 and PLR1702, raising a limit, adding an exclusion or adding a noqa comment is not a fix.
TODO without its issue (TD002, TD003): do the work now, or write the number of its issue in the brackets, such as TODO(#12). A name in the brackets, a web link or a noqa comment is not a fix.
Subprocess call (S603): use a fixed command, or check outside input before the call. Ruff cannot see that check, so once the call is safe, on the reported line add "# noqa: S603  # false-positive: <why the command is safe>".
Any other rule: change the code. Only where the rule is wrong about the reported line, add there "# noqa: <code>  # false-positive: <why>".
A noqa comment without a true reason, or an exclusion, is not a fix.
EOT
fi
exit "$status"
