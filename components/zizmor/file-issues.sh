#!/usr/bin/env bash
set -euo pipefail
shopt -s inherit_errexit

: "${FLAGGED:?FLAGGED JSON array is required}"

title='Daily fleet audit fails on the default branch'
marker='<!-- melodic-software/standards maintenance-audit-action-pins -->'

render_issue_body() {
  node "$(dirname "${BASH_SOURCE[0]}")/../../.github/capabilities/fleet-audit/public-issue-body.ts" "$marker" "$@"
}

file_issue() {
  local name="$1" failed="$2" url="$3"
  local repository="melodic-software/$name" body render_status existing number state
  if [[ -z "$name" || -z "$failed" || -z "$url" ]]; then
    echo "::error::incomplete flagged entry (repository='$name' failed='$failed' url='$url')" >&2
    return 1
  fi
  body="$(render_issue_body "$repository" "$failed" "$url")"
  render_status=$?
  ((render_status == 0)) || return "$render_status"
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
  gh issue edit "$number" -R "$repository" --title "$title" --body "$body" || return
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
