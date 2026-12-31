#!/usr/bin/env bash
set -euo pipefail
shopt -s inherit_errexit

route="repos/melodic-software/${REPOSITORY:?}"
head="$(gh api "$route/pulls/${NUMBER:?}" --jq .head.sha)"
run="$(gh api "$route/actions/workflows/pr-require-checks.yml/runs?event=pull_request&head_sha=$head&status=success&per_page=1" --jq '.workflow_runs[].id')"
if [[ -z $run ]]; then
  echo "::error::$REPOSITORY#$NUMBER has no passed run of PR Require Checks for its newest commit. A review starts only after such a run. Fix: let the checks pass."
  exit 1
fi
# Why: the review listens for the end of this workflow, and its last job is the cheapest one to repeat.
job="$(gh api "$route/actions/runs/$run/jobs?per_page=100" --jq '.jobs[] | select(.name == "CI Status") | .id')"
gh api -X POST "$route/actions/jobs/${job:?the run has no job CI Status}/rerun" --silent
echo "Started CI Status of $REPOSITORY#$NUMBER again. Its end starts the review."
