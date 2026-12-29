# shellcheck shell=bash

: "${root:?set root to the repository root before sourcing this file}"

write_check_defaults() {
  local directory="$1/components/check-defaults"
  mkdir -p "$directory"
  cp "$root/components/check-defaults/git-hook-budget.sh" "$directory/"
  printf '{ "staticAnalysis": { "mode": "enforcing", "tools": { "biome": { "mode": "auto" } } }, "gitHookBudgetMs": %d }\n' "${2:-1}" \
    >"$directory/check-defaults.json"
}
