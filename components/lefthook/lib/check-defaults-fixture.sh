# shellcheck shell=bash

write_check_defaults() {
  local directory="$1/components/check-defaults"
  mkdir -p "$directory"
  printf '{ "staticAnalysis": { "mode": "enforcing", "tools": { "biome": { "mode": "auto" } } } }\n' \
    >"$directory/check-defaults.json"
}
