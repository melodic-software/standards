#!/usr/bin/env bash
set -euo pipefail

dest_paths_file="${DEST_PATHS_FILE:-distribution/dest-paths.json}"
enrolled_merge_repos=""
if [[ -f "$dest_paths_file" ]]; then
  enrolled_merge_repos="$(
    jq -r '
      .targets
      | to_entries[]
      | select((.value | index(".github/workflows/on-pull-request-merge.yml")) != null)
      | .key
    ' "$dest_paths_file" | tr '\n' ' '
  )"
fi

selected="${INPUT_REPOSITORIES:-${MERGE_REPOSITORIES-}}"
merge=""
report=""
for repository in ${selected//,/ }; do
  if [[ ${REPORT_ONLY:?} == false && " ${MERGE_REPOSITORIES-} " == *" $repository "* && " ${enrolled_merge_repos} " != *" $repository "* ]]; then
    merge+="${merge:+,}$repository"
  else
    report+="${report:+,}$repository"
  fi
done
printf 'merge=%s\nreport=%s\n' "$merge" "$report" >>"${GITHUB_OUTPUT:?}"
