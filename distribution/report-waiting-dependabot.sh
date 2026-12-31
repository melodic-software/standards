#!/usr/bin/env bash
set -euo pipefail
shopt -s inherit_errexit

marker='<!-- melodic-software/standards dependabot-update-waiting -->'
cutoff="$(date -u -d '24 hours ago' +%Y-%m-%dT%H:%M:%SZ)"
now="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
query="org:melodic-software is:pr is:open draft:false author:app/dependabot created:<$cutoff -label:do-not-merge -label:needs-human"

render_message() {
  cat <<EOF
${marker}
This update has been open for more than a day and has not merged by itself. A real HIGH or CRITICAL security finding always waits for the owner. Otherwise the first line that applies says what to do:

1. \`CI Status\` is red or missing: fix the cause, or close this pull request.
2. This repository starts no AI review of Dependabot updates: an agent session reviews and merges.
3. The update needs an AI review, and no automatic review passed on its newest commit. The [Dependabot policy](https://github.com/melodic-software/standards/blob/main/components/dependabot-policy/README.md) names these updates. If a review stopped or reported a finding, an agent session decides. If a review waits for quota, do not merge without it: once the time that it names is over, or is unknown, use the [Dependabot command](https://docs.github.com/en/code-security/reference/supply-chain-security/dependabot-pull-request-comment-commands) that recreates the pull request. Its new commit starts a review. If none ran, an agent session reviews and merges, or uses the same command. A run of \`On Pull Request Review\` on \`main\` with the number $1 gives a verdict to read, but does not start the merge.

To keep this pull request open on purpose, add the label \`do-not-merge\`. This message comes once.
EOF
}

waiting="$(gh api --paginate -X GET search/issues -f q="$query" --jq '.items[] | "\(.repository_url | split("/") | last) \(.number)"')"
new=0
known=0
quota=0
failed=0
while read -r name number; do
  [[ ",${REPOSITORIES:?}," == *",$name,"* ]] || continue
  route="repos/melodic-software/$name/issues/$number/comments"
  own_message="select(.user.login == \"${APP_SLUG:?}[bot]\" and (.body | startswith(\"$marker\")))"
  if ! head="$(gh api "repos/melodic-software/$name/pulls/$number" --jq .head.sha)"; then
    failed=$((failed + 1))
    continue
  fi
  quota_wait="select(.user.login == \"melodic-automation-lanes[bot]\") | .body | capture(\"<!-- automation-review-pull-request:v1 sha=$head outcome=waiting [^>]*resets_at=(?<reset>[^ ]+)\") | select(.reset > \"$now\")"
  if ! found="$(gh api --paginate "$route" --jq ".[] | ($own_message | \"known\"), ($quota_wait | \"quota\")")"; then
    failed=$((failed + 1))
    continue
  fi
  if [[ $found == *known* ]]; then
    known=$((known + 1))
    continue
  fi
  if [[ $found == *quota* ]]; then
    quota=$((quota + 1))
    continue
  fi
  message="$(render_message "$number")"
  if [[ ${DRY_RUN:-false} == false ]] && ! gh api -X POST "$route" -f body="$message" --silent; then
    failed=$((failed + 1))
    continue
  fi
  new=$((new + 1))
done <<<"$waiting"
printf 'Open for more than a day: %d new, %d reported before, %d waiting for quota, %d failed.\n' "$new" "$known" "$quota" "$failed"
[[ $failed -eq 0 ]]
