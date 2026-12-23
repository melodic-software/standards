#!/usr/bin/env bash
set -euo pipefail

index="$(dirname -- "${BASH_SOURCE[0]}")/dest-paths.json"
selected="${INPUT_REPOSITORIES:-}"
if [[ -z $selected ]]; then
  selected="$(jq -er '
    [.targets | to_entries[]
      | select(.value | index(".github/workflows/pr-automerge-dependabot.yml"))
      | .key]
    | select(length > 0) | join(",")
  ' "$index")"
fi

merge=""
report=""
for repository in ${selected//,/ }; do
  if [[ ${REPORT_ONLY:?} == false && " ${MERGE_REPOSITORIES:-} " == *" $repository "* ]]; then
    merge+="${merge:+,}$repository"
  else
    report+="${report:+,}$repository"
  fi
done
printf 'merge=%s\nreport=%s\n' "$merge" "$report" >>"${GITHUB_OUTPUT:?}"
