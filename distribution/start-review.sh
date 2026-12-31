#!/usr/bin/env bash
set -euo pipefail
shopt -s inherit_errexit

if [[ ! ${REPOSITORY:-} =~ ^[A-Za-z0-9._-]*[A-Za-z0-9_-][A-Za-z0-9._-]*$ || ! ${NUMBER:-} =~ ^[1-9][0-9]*$ ]]; then
  echo "::error::Invalid input. Fix: give the name of one repository without its owner, and the number of one pull request."
  exit 1
fi
[[ ${1:-} != check ]] || exit 0

route="repos/melodic-software/$REPOSITORY"
if ! head="$(gh api "$route/pulls/$NUMBER" --jq .head.sha)"; then
  echo "::error::$REPOSITORY#$NUMBER cannot be read. The App token may only start checks, so this works for public repositories. Fix: check the name and the number; for a private repository, start its review workflow by hand."
  exit 1
fi
run="$(gh api "$route/actions/workflows/pr-require-checks.yml/runs?event=pull_request&head_sha=$head&per_page=1" --jq '.workflow_runs[] | select(.status == "completed" and .conclusion == "success") | .id')"
if [[ -z $run ]]; then
  echo "::error::The newest run of PR Require Checks for the newest commit of $REPOSITORY#$NUMBER has not passed. A review starts only after such a run. Fix: let the checks pass."
  exit 1
fi
last_job="$(gh api "$route/actions/runs/$run/jobs?per_page=100" --jq '.jobs[] | select(.name == "CI Status") | .id')"
gh api -X POST "$route/actions/jobs/${last_job:?the run has no job CI Status}/rerun" --silent
echo "Started CI Status of $REPOSITORY#$NUMBER again. Its end starts the review workflow, which decides whether a review runs. For Dependabot it allows one review per commit within 24 hours."
