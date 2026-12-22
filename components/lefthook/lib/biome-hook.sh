# shellcheck shell=sh

exit_unless_biome_enforced() {
  if [ -f automation.json ]; then
    command -v jq >/dev/null 2>&1 || {
      echo "$1: jq is not on PATH to read automation.json, so Biome was not run. Install it: https://jqlang.org/download/" >&2
      exit 0
    }
    jq -e '
      .checks.staticAnalysis as $analysis
      | ($analysis.tools.biome.mode // $analysis.mode) as $mode
      | (.checks.languages // [] | index("javascript") != null)
      and ($mode == "enforcing" or $mode == "auto")
      and ($analysis.tools.biome.enabled != false)
    ' automation.json >/dev/null
    case $? in
      0) return ;;
      1) ;;
      *)
        echo "$1: automation.json is empty, invalid JSON or the wrong shape, so Biome was not run. Fix: repair the file; any jq error above says where. Not a fix: deleting it." >&2
        exit 1
        ;;
    esac
  fi
  echo "$1: skipped, because this repository has no biome.json or biome.jsonc and automation.json does not enforce Biome." >&2
  exit 0
}

find_biome() {
  if [ -x node_modules/.bin/biome ]; then
    echo node_modules/.bin/biome
  elif command -v biome >/dev/null 2>&1; then
    echo biome
  else
    echo "$1: biome is not installed (node_modules/.bin/biome or PATH). Install it: https://biomejs.dev/guides/getting-started/" >&2
    return 1
  fi
}
