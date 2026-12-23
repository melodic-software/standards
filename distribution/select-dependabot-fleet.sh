#!/usr/bin/env bash
set -euo pipefail

selected="${INPUT_REPOSITORIES:-${MERGE_REPOSITORIES-}}"
merge=""
report=""
for repository in ${selected//,/ }; do
  if [[ ${REPORT_ONLY:?} == false && " ${MERGE_REPOSITORIES-} " == *" $repository "* ]]; then
    merge+="${merge:+,}$repository"
  else
    report+="${report:+,}$repository"
  fi
done
printf 'merge=%s\nreport=%s\n' "$merge" "$report" >>"${GITHUB_OUTPUT:?}"
