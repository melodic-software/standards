#!/bin/sh
# shellcheck shell=sh
src=$(printf '%s\n' "$0" | tr '\134' '/')
case "$src" in
  */info/lefthook-remotes/*) ;;
  *) exit 0 ;;
esac
[ "$#" -gt 0 ] || exit 0

automation_enforces_biome() {
  [ -f automation.json ] || return 1
  if command -v jq >/dev/null 2>&1; then
    jq -e '
      (.checks.languages // [] | index("javascript") != null)
      and (.checks.staticAnalysis.mode == "enforcing")
      and (.checks.staticAnalysis.tools.biome.enabled != false)
      and (.checks.ratchets.biome != true)
    ' automation.json >/dev/null 2>&1
    return $?
  fi
  return 1
}

standards_root=${src%/.lefthook/pre-commit/*}
use_remote_biome=0
if [ ! -f biome.json ] && [ ! -f biome.jsonc ]; then
  if [ -f "$standards_root/components/biome/biome.json" ] && automation_enforces_biome; then
    use_remote_biome=1
  else
    exit 0
  fi
fi

if [ -x node_modules/.bin/biome ]; then
  bin=node_modules/.bin/biome
elif command -v biome >/dev/null 2>&1; then
  bin=biome
else
  echo 'standards-lint-js: biome is not installed (node_modules/.bin/biome or PATH). Install it: https://biomejs.dev/guides/getting-started/' >&2
  exit 1
fi

if [ "$use_remote_biome" -eq 1 ]; then
  "$bin" lint --config-path "$standards_root/components/biome/biome.json" --no-errors-on-unmatched "$@" || exit $?
  if [ -f "$standards_root/components/biome/biome-complexity.json" ]; then
    exec "$bin" lint --config-path "$standards_root/components/biome/biome-complexity.json" --no-errors-on-unmatched "$@"
  fi
  exit 0
fi

"$bin" lint --no-errors-on-unmatched "$@" || exit $?
if [ -f biome-complexity.json ]; then
  exec "$bin" lint --config-path biome-complexity.json --no-errors-on-unmatched "$@"
fi
