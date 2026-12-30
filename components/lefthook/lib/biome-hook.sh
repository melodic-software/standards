# shellcheck shell=sh

BIOME_MISSING_STATUS=127

has_automation_settings() {
  for settings_file in automation.json .github/automation.json; do
    [ ! -f "$settings_file" ] || return 0
    ! git cat-file -e "HEAD:./$settings_file" 2>/dev/null || return 0
  done
  return 1
}

find_biome() {
  if [ -x node_modules/.bin/biome ]; then
    biome_bin=node_modules/.bin/biome
  elif command -v biome >/dev/null 2>&1; then
    biome_bin=biome
  else
    biome_bin=""
  fi
}

refuse_missing_biome() {
  checks_missing_tool biome 'npm ci if package.json lists @biomejs/biome, otherwise https://biomejs.dev/guides/getting-started/'
}

# Why: only the organization's rules and the version check need Node, so a repository with its own Biome rules works without it.
run_biome_without_node() {
  ! command -v node >/dev/null 2>&1 || return 0
  [ "$2" != command ] || [ ! -f package.json ] || return 0
  biome_command=$3
  shift 3
  "$biome_bin" "$biome_command" --no-errors-on-unmatched "$@"
  exit
}

run_biome_step() {
  standards_root=$1
  shift
  find_biome
  if ! has_automation_settings; then
    if [ ! -f biome.json ] && [ ! -f biome.jsonc ]; then
      echo "$1: skipped, because the automation.json settings do not enforce Biome and this repository has no biome.json or biome.jsonc." >&2
      exit 0
    fi
    [ -n "$biome_bin" ] || refuse_missing_biome
    run_biome_without_node "$@"
  fi
  checks_require_tool node 'https://nodejs.org/en/download' 'this check'
  BIOME_BIN=$biome_bin node "$standards_root/components/lefthook/lib/biome-run.mjs" "$@"
  biome_status=$?
  [ "$biome_status" -ne "$BIOME_MISSING_STATUS" ] || refuse_missing_biome
  exit "$biome_status"
}
