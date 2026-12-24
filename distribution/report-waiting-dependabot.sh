#!/usr/bin/env bash
set -euo pipefail

marker='<!-- melodic-software/standards dependabot-update-waiting -->'
cutoff="$(date -u -d '24 hours ago' +%Y-%m-%dT%H:%M:%SZ)"
query="org:melodic-software is:pr is:open draft:false author:app/dependabot created:<$cutoff -label:do-not-merge -label:needs-human"

render_message() {
  cat <<EOF
${marker}
This update has been open for more than a day and has not merged by itself. The first line that applies says what to do:

1. \`CI Status\` is red or missing: fix the cause, or close this pull request.
2. The update needs an AI review and has no clean verdict comment for its newest commit. The [Dependabot policy](https://github.com/melodic-software/standards/blob/main/components/dependabot-policy/README.md) names these updates. If no review ran, run the workflow \`On Pull Request Review\` on \`main\` with the number $1. If a review stopped or reported a finding, a person decides.
3. This repository has no AI review, or it does not merge package updates by itself: a person reviews and merges.

To keep this pull request open on purpose, add the label \`do-not-merge\`. This message comes once.
EOF
}

waiting="$(gh api --paginate -X GET search/issues -f q="$query" --jq '.items[] | "\(.repository_url | split("/") | last) \(.number)"')"
new=0
known=0
while read -r name number; do
  [[ ",${REPOSITORIES:?}," == *",$name,"* ]] || continue
  route="repos/melodic-software/$name/issues/$number/comments"
  reported="$(gh api --paginate "$route" --jq ".[] | select(.body | startswith(\"$marker\")) | .id")"
  if [[ -n $reported ]]; then
    known=$((known + 1))
    continue
  fi
  if [[ ${DRY_RUN:-false} == false ]]; then
    gh api -X POST "$route" -f body="$(render_message "$number")" --silent
  fi
  new=$((new + 1))
done <<<"$waiting"
printf 'Open for more than a day: %d new, %d reported before.\n' "$new" "$known"
