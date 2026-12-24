#!/usr/bin/env bash
set -euo pipefail
shopt -s inherit_errexit

: "${FLAGGED:?FLAGGED JSON array is required}"

title='Daily fleet audit fails on the default branch'
marker='<!-- melodic-software/standards maintenance-audit-action-pins -->'
docs='https://github.com/melodic-software/standards/blob/main/components'

render_issue_body() {
  local repository="${1:?repository is required}"
  local failed="${2:?failed checks are required}"
  local url="${3:?failing job URL is required}"
  cat <<EOF
${marker}

## Steps to reproduce

1. Run the daily [fleet audit](${docs}/zizmor/README.md#fleet-sweep) against the default branch of \`${repository}\`.
2. Open the failing job log at ${url} and expand the group \`Audit ${repository#*/}\`. Each finding is an error line there.

## Expected behavior

The default branch of \`${repository}\` passes all three checks with zero findings:

- **Audit with zizmor**: the workflows and actions pass [zizmor](${docs}/zizmor/README.md).
- **Check action pins**: every \`uses:\` ref is pinned as the \`unpinned-uses\` rule of the [same policy](${docs}/zizmor/README.md) requires.
- **Check Dependabot policy**: \`.github/dependabot.yml\` meets the [Dependabot policy](${docs}/dependabot-policy/README.md).

## Actual behavior

The daily fleet audit failed on the default branch at: ${failed}.

Latest failing job: ${url}

## Fix

Correct every finding of the checks named above in \`${repository}\` and merge the change to the default branch. For a Dependabot finding, the log also prints the command that shows it in full; where that finding names its own fix, make the change in the file it names, which can be the policy in \`melodic-software/standards\`. Close this issue once the next daily audit passes; the audit does not close it.

Not a fix: a \`# zizmor: ignore\` comment, deleting \`.github/dependabot.yml\` or one of its \`updates\` entries, a Dependabot exception whose reason is not true, or closing this issue while a check still fails, because the next audit reopens it.

## Severity

medium

## Severity justification

Until they are fixed, findings on the default branch leave a gap in workflow security, action pinning or dependency updates.
EOF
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
