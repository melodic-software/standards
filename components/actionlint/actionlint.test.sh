#!/usr/bin/env bash
set -uo pipefail
root="$(git rev-parse --show-toplevel)"
# shellcheck source=harness/shell/lib.sh
source "$root/harness/shell/lib.sh"
# shellcheck source=components/lefthook/lib/stated-fix-helpers.sh
source "$root/components/lefthook/lib/stated-fix-helpers.sh"

cd "$root" || exit 1
config='.github/actionlint.yaml'

if ! command -v actionlint >/dev/null 2>&1; then
  skip_suite 'actionlint not installed'
fi

# actionlint resolves the config and workflows from the project root, so the fixtures run in a
# scratch repo: https://github.com/rhysd/actionlint/blob/main/docs/config.md
work="$(mktemp -d)" || exit 2
trap 'rm -rf -- "$work"' EXIT
project="$work/project"
make_repo "$project"
mkdir -p "$project/.github/workflows"
cp "$config" "$project/.github/"
cp components/actionlint/fixtures/good/fleet-runner-labels.yml "$project/.github/workflows/"

fleet_message='label "melodic-ubuntu-24.04-x64" is unknown'
review_message='label "melodic-review-ubuntu-24.04-x64" is unknown'
undeclared_message='label "melodic-undeclared-ubuntu-24.04-x64" is unknown'

lint() { (cd "$project" && actionlint -no-color 2>&1); }

out="$(lint)"
rc=$?
assert_exit 'fleet-label workflow lints clean with the config' 0 "$rc"
assert_silent 'configured run emits no findings' "$out"

mkdir -p "$project/.github/actions/local-check"
cat <<'EOF' >"$project/.github/actions/local-check/action.yml"
name: Local Check
description: Scratch action for same-repository $/ reference check.
runs:
  using: composite
  steps:
    - name: Run check
      run: exit 0
      shell: bash
EOF
cat <<'EOF' >"$project/.github/workflows/parallel-and-self-ref.yml"
name: Parallel And Self Ref
on: push
permissions:
  contents: read
jobs:
  verify:
    runs-on: melodic-ubuntu-24.04-x64
    timeout-minutes: 5
    steps:
      - uses: $/.github/actions/local-check
      - parallel:
          - name: First check
            run: exit 0
          - name: Second check
            run: exit 0
EOF
out="$(lint)"
rc=$?
assert_exit 'workflow with $/ action ref and parallel steps lints clean' 0 "$rc"
assert_silent '$/ and parallel steps emit no findings' "$out"
rm -rf "$project/.github/actions" "$project/.github/workflows/parallel-and-self-ref.yml"

assert_timeout_finding() {
  local case="$1" old="$2" new="$3" expected="$4" file="$project/.github/workflows/fleet-runner-labels.yml" original
  original="$(<"$file")"
  printf '%s\n' "${original/"$old"/"$new"}" >"$file"
  assert_contains "$case is reported" "$(lint)" "fleet-runner-labels.yml:$expected"
  printf '%s\n' "$original" >"$file"
}
assert_timeout_finding 'a job without a timeout' $'    timeout-minutes: 5\n' '' \
  '4:3: "timeout-minutes" is not set in job "build"'
assert_timeout_finding 'a timeout of zero' 'minutes: 5' 'minutes: 0' \
  '6:22: value at "timeout-minutes" must be greater than zero'

cp components/actionlint/fixtures/bad/unknown-runner-label.yml "$project/.github/workflows/"
out="$(lint)"
rc=$?
assert_nonzero 'an undeclared fleet-shaped label still fails with the config' "$rc"
assert_contains 'an undeclared fleet-shaped label is still rejected' "$out" "$undeclared_message"
assert_not_contains 'the declared fleet label stays admitted' "$out" "$fleet_message"

rm "$project/.github/actionlint.yaml" \
  "$project/.github/workflows/unknown-runner-label.yml"
out="$(lint)"
rc=$?
assert_nonzero 'fleet-label workflow fails without the config (removal tripwire)' "$rc"
assert_contains 'control run reports the build fleet label' "$out" "$fleet_message"
assert_contains 'control run reports the review fleet label' "$out" "$review_message"

check_stated_fix() {
  local job=standards-actionlint file=.github/workflows/greet.yml planted
  planted=$'name: Greet\non: push\njobs:\n  greet:\n    runs-on: ubuntu-latest\n    timeout-minutes: 5\n    steps:\n      - run: echo "${{ github.no_such_name }}"'
  assert_contains "$job says to correct the workflow" "$(stated_text standards-actionlint)" \
    'Correct the workflow at each file:line:column above, or install the missing tool. The name in [brackets] is the check'
  new_hook_consumer "$work"
  mkdir -p "$consumer/.github/workflows"
  printf '%s\n' "$planted" >"$consumer/$file"
  expect_job_fails 'an unknown property' "$file:8:" "$job" "$file"
  assert_contains "$job names the check in brackets" "$out" '[expression]'
  printf '%s\n' "${planted/no_such_name/event_name}" >"$consumer/$file"
  expect_stated_fix_passes 'the right property' "$job" "$file"
}
check_stated_fix

[[ $FAILED -eq 0 ]] || exit 1
