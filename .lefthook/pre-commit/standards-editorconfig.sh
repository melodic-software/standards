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
standards_root=${src%/.lefthook/pre-commit/*}
# shellcheck source=../../components/lefthook/lib/missing-tool.sh
. "$standards_root/components/lefthook/lib/missing-tool.sh" || exit 1
ec_bin=""
for candidate in editorconfig-checker ec ec-windows-amd64; do
  if command -v "$candidate" >/dev/null 2>&1; then
    ec_bin="$candidate"
    break
  fi
done
[ -n "$ec_bin" ] || checks_missing_tool editorconfig-checker 'https://github.com/editorconfig-checker/editorconfig-checker#installation'
exclude=""
if [ -f automation.json ]; then
  command -v jq >/dev/null 2>&1 || checks_require_tool node 'https://nodejs.org/en/download'
  # shellcheck source=../../components/lefthook/lib/automation-conventions.sh
  . "$standards_root/components/lefthook/lib/automation-conventions.sh" || exit 1
  AUTOMATION_CONVENTIONS_DIR="$standards_root/components/lefthook/lib"
  patterns=$(automation_conventions_get automation.json checks.runChecks.editorconfigExclude)
  if [ "$?" -eq 2 ]; then
    echo 'standards-editorconfig: automation.json could not be read. Fix: correct its JSON. Not a fix: deleting the file.' >&2
    exit 1
  fi
  exclude=$(printf '%s' "$patterns" | tr -s '[:space:]' '|' | sed 's/^|//; s/|$//')
fi
# editorconfig-checker reads one config: the repository's own replaces this one whole.
# https://github.com/editorconfig-checker/editorconfig-checker#configuration
config="$standards_root/.editorconfig-checker.json"
if [ -f .editorconfig-checker.json ]; then config=.editorconfig-checker.json; fi
exec "$ec_bin" -config "$config" ${exclude:+-exclude "$exclude"} "$@"
