#!/usr/bin/env bash
set -euo pipefail

: "${FLAGGED:?FLAGGED JSON array is required}"

title='Daily zizmor sweep fails on the default branch'
marker='<!-- melodic-software/standards maintenance-audit-action-pins -->'

file_issue() {
  local repository="melodic-software/$1" body existing number state
  body="$(printf '%s\nOn the default branch of this repository, the daily [zizmor sweep](https://github.com/melodic-software/standards/blob/main/components/zizmor/README.md#fleet-sweep) failed at: %s.\n\nThe error lines are in the latest failing job: %s\n' \
    "$marker" "$2" "$3")"
  existing="$(gh api -X GET search/issues -f q="repo:$repository is:issue in:body \"$marker\"" --jq '.items' |
    jq -r --arg marker "$marker" \
      'map(select((.body // "") | startswith($marker + "\n") or startswith($marker + "\r\n")))[0] // empty | "\(.number) \(.state)"')" || return
  if [[ -z "$existing" ]]; then
    gh issue create -R "$repository" --type Bug --title "$title" --body "$body"
    return
  fi
  read -r number state <<<"$existing"
  if [[ "$state" == closed ]]; then
    gh issue reopen "$number" -R "$repository" || return
  fi
  gh issue edit "$number" -R "$repository" --body "$body" || return
  echo "Updated $repository#$number"
}

status=0
while IFS=$'\t' read -r name failed url; do
  # shellcheck disable=SC2310 # intentional: file_issue handles internal failures and returns nonzero
  if ! file_issue "$name" "$failed" "$url"; then
    echo "::error::could not file the issue in melodic-software/$name"
    status=1
  fi
done < <(jq -r '.[] | [.repository, (.failed | join(" and ")), .url] | @tsv' <<<"$FLAGGED")
exit "$status"
