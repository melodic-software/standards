#!/usr/bin/env bash
set -euo pipefail

index="$(dirname -- "${BASH_SOURCE[0]}")/dest-paths.json"
repositories="${INPUT_REPOSITORIES:-}"
if [[ -z $repositories ]]; then
  repositories="$(jq -er '
    [.targets | to_entries[]
      | select(.value | index(".github/workflows/pr-automerge-dependabot.yml"))
      | .key]
    | select(length > 0) | join(",")
  ' "$index")"
fi
printf 'repositories=%s\n' "$repositories" >>"${GITHUB_OUTPUT:?}"
