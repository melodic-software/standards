#!/usr/bin/env bash
set -euo pipefail

: "${FLAGGED:?FLAGGED JSON array is required}"

title='Daily zizmor sweep fails on the default branch'
marker='<!-- melodic-software/standards maintenance-audit-action-pins -->'

render_issue_body() {
  local repository="${1:?repository is required}"
  local failed="${2:?failed checks are required}"
  local url="${3:?failing job URL is required}"
  cat <<EOF
${marker}

## Steps to reproduce

1. Run the daily [zizmor sweep](https://github.com/melodic-software/standards/blob/main/components/zizmor/README.md#fleet-sweep) against the default branch of \`${repository}\`.
2. Inspect the failing job log at ${url}.

## Expected behavior

The default branch of \`${repository}\` passes the fleet zizmor and action-pin checks with zero findings.

## Actual behavior

The daily [zizmor sweep](https://github.com/melodic-software/standards/blob/main/components/zizmor/README.md#fleet-sweep) failed on the default branch at: ${failed}.

Latest failing job: ${url}

## Severity

medium

## Severity justification

Default-branch workflow audit findings leave workflow security or action-pinning policy regressions unaddressed until remediated.
EOF
}

file_issue() {
  local name="$1" failed="$2" url="$3"
  local repository="melodic-software/$name" body existing number state
  if [[ -z "$name" || -z "$failed" || -z "$url" ]]; then
    echo "::error::incomplete flagged entry (repository='$name' failed='$failed' url='$url')" >&2
    return 1
  fi
  body="$(render_issue_body "$repository" "$failed" "$url")"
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
