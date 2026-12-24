#!/usr/bin/env bash
set -uo pipefail
root="$(git rev-parse --show-toplevel)"
# shellcheck source=harness/shell/lib.sh
source "$root/harness/shell/lib.sh"
# shellcheck source=components/lefthook/lib/stated-fix-helpers.sh
source "$root/components/lefthook/lib/stated-fix-helpers.sh"

for tool in jq node; do
  command -v "$tool" >/dev/null 2>&1 || skip_suite "$tool not installed"
done

work="$(mktemp -d)" || exit 2
trap 'rm -rf "$work"' EXIT
export GIT_CONFIG_GLOBAL="$work/gitconfig" GIT_CONFIG_NOSYSTEM=1
new_hook_consumer "$work"

cp -R "$root/components/literal-ban-policy" "$remote/components/"
mkdir -p "$remote/.github"
cp "$root/.github/zizmor.yaml" "$remote/.github/"
cp "$root/.hadolint.yaml" "$remote/"

add_stand_in() {
  local tool="$1" body="$2"
  command -v "$tool" >/dev/null 2>&1 && return
  mkdir -p "$work/bin"
  printf '#!/usr/bin/env bash\n%s\n' "$body" >"$work/bin/$tool"
  chmod +x "$work/bin/$tool"
  PATH="$work/bin:$PATH"
}
add_stand_in zizmor '! grep -Hn "pull_request_target" "${@: -1}"'
add_stand_in hadolint '! grep -Hn "FROM ubuntu:latest" "${@: -1}"'

check_lint_jq() {
  local job=standards-lint-jq
  assert_contains "$job says to fix jq syntax" "$(stated_text standards-lint-jq)" 'Fix the jq syntax error'
  printf '.foo | [\n' >"$consumer/query.jq"
  expect_job_fails 'broken jq filter' 'query.jq' "$job" query.jq
  printf '.items[] | .name\n' >"$consumer/query.jq"
  expect_stated_fix_passes 'valid input-dependent jq filter' "$job" query.jq
  printf 'to_entries\n' >"$consumer/entries.jq"
  expect_stated_fix_passes 'valid to_entries jq filter' "$job" entries.jq
  printf 'input\n' >"$consumer/input.jq"
  expect_stated_fix_passes 'valid input jq filter' "$job" input.jq
  printf 'select(.name == $name)\n' >"$consumer/arg.jq"
  expect_stated_fix_passes 'valid --arg $name jq filter' "$job" arg.jq

  mkdir -p "$consumer/jq/shared" "$consumer/jq/reports"
  printf 'def shout: ascii_upcase;\n' >"$consumer/jq/shared/text.jq"
  expect_stated_fix_passes 'a library that holds only functions' "$job" jq/shared/text.jq
  printf 'include "text" {"search": "../shared"};\ndef title: shout;\n' >"$consumer/jq/reports/titles.jq"
  expect_stated_fix_passes 'a library that includes another one' "$job" jq/reports/titles.jq
  printf 'include "titles";\n.name | title\n' >"$consumer/jq/reports/report.jq"
  expect_stated_fix_passes 'a program that includes a library beside it' "$job" jq/reports/report.jq
  printf 'def shout: ascii_upcase\n' >"$consumer/jq/shared/text.jq"
  expect_job_fails 'a syntax error in a library' 'jq/shared/text.jq: jq: error: syntax error' "$job" jq/shared/text.jq
}
check_lint_jq

check_literal_ban() {
  local job=standards-literal-ban
  assert_contains "$job says to fix the banned pattern" "$(stated_text standards-literal-ban)" 'Fix the banned pattern'
  rm "$consumer/automation.json"
  mkdir -p "$consumer/.github/workflows"
  printf 'name: Bad\non: pull_request\njobs:\n  a:\n    runs-on: ubuntu-latest\n    steps:\n      - run: echo ok\n' \
    >"$consumer/.github/workflows/ci.yml"
  expect_job_fails 'floating runner label' 'floating-runner-latest' "$job" .github/workflows/ci.yml
  printf 'name: Good\non: pull_request\njobs:\n  a:\n    runs-on: ubuntu-24.04\n    steps:\n      - run: echo ok\n' \
    >"$consumer/.github/workflows/ci.yml"
  expect_stated_fix_passes 'pinned runner label' "$job" .github/workflows/ci.yml

  printf 'jobs:\n  a:\n    runs-on: ubuntu-latest\n' >"$consumer/.github/workflows/legacy.yml"
  git -C "$consumer" add -A
  git -C "$consumer" commit -q --no-verify -m 'legacy workflow'
  printf 'name: Legacy\njobs:\n  a:\n    runs-on: ubuntu-latest\n' >"$consumer/.github/workflows/legacy.yml"
  expect_stated_fix_passes 'an unrelated line above a committed finding' "$job" .github/workflows/legacy.yml
  printf '  b:\n    runs-on: ubuntu-latest\n' >>"$consumer/.github/workflows/legacy.yml"
  expect_job_fails 'one more of a committed finding' 'legacy.yml:6: floating-runner-latest' "$job" .github/workflows/legacy.yml
  assert_not_contains "$job leaves out the committed finding" "$out" 'legacy.yml:4:'

  git -C "$consumer" checkout -qb other
  git -C "$consumer" commit -qa --no-verify -m 'other branch'
  git -C "$consumer" checkout -q -
  git -C "$consumer" merge -q --no-ff --no-commit other
  expect_stated_fix_passes 'a finding that the merged branch holds' "$job" .github/workflows/legacy.yml
  git -C "$consumer" commit -q --no-verify -m 'merge'
  printf '{ "checks": {} }\n' >"$consumer/automation.json"
}
check_literal_ban

check_zizmor() {
  local job=standards-zizmor
  assert_contains "$job says to fix workflow security finding" "$(stated_text standards-zizmor)" 'Fix the workflow security finding'
  mkdir -p "$consumer/.github/workflows"
  printf 'name: Risk\non: pull_request_target\npermissions: {}\njobs:\n  a:\n    runs-on: ubuntu-24.04\n    steps:\n      - uses: actions/checkout@v4\n        with:\n          ref: ${{ github.event.pull_request.head.sha }}\n' \
    >"$consumer/.github/workflows/risk.yml"
  expect_job_fails 'dangerous pull_request_target checkout' 'risk.yml' "$job" .github/workflows/risk.yml
  printf 'name: Safe\non: pull_request\npermissions: {}\njobs:\n  a:\n    runs-on: ubuntu-24.04\n    permissions:\n      contents: read\n    steps:\n      - uses: actions/checkout@v4\n        with:\n          persist-credentials: false\n' \
    >"$consumer/.github/workflows/risk.yml"
  expect_stated_fix_passes 'safe pull_request workflow' "$job" .github/workflows/risk.yml
}
check_zizmor

expect_zizmor_config() {
  local label="$1" expected="$2"
  PATH="$work/config-printer:$PATH" run_job standards-zizmor .github/workflows/ci.yml
  assert_eq "standards-zizmor passes to zizmor $label" "$expected" "$out"
}

check_zizmor_config() {
  local shared own=$'rules:\n  unpinned-uses:\n    ignore:\n      - own.yml'
  mkdir -p "$work/config-printer"
  printf '#!/bin/sh\nwhile [ "$1" != --config ]; do shift; done\ncat "$2"\n' >"$work/config-printer/zizmor"
  chmod +x "$work/config-printer/zizmor"
  printf 'rules:\n  dangerous-triggers:\n    ignore:\n      - shared.yml\n  unpinned-uses:\n    config: {}\n' >"$remote/.github/zizmor.yaml"
  shared="$(<"$remote/.github/zizmor.yaml")"
  local merged=$'rules:\n  dangerous-triggers:\n    ignore:\n      - reviewed.yml\n      - shared.yml\n  unpinned-uses:\n    config: {}\n  github-app:\n    ignore:\n      - token.yml'

  expect_zizmor_config 'the shared rules when the repository has none' "$shared"

  printf 'rules:\n  dangerous-triggers:\n    ignore:\n      # why: https://example.com\n      - reviewed.yml:3\n  "github-app":\n    ignore:\n      - "token.yml#app-token"\n' \
    >"$consumer/.github/zizmor.yaml"
  expect_zizmor_config 'each ignore of the repository under its own rule' "$merged"
  sed -i.lf $'s/$/\r/' "$consumer/.github/zizmor.yaml"
  expect_zizmor_config 'the same ignores from a file with CRLF line ends' "$merged"

  mv "$consumer/.github/zizmor.yaml" "$consumer/.github/zizmor-local.yaml"
  printf '%s\n' "$own" >"$consumer/.github/zizmor.yaml"
  expect_zizmor_config 'the shared rules with zizmor-local.yaml beside a complete configuration' "$merged"
  rm "$consumer/.github/zizmor-local.yaml"
  expect_zizmor_config 'a complete configuration alone' "$own"
  rm "$consumer"/.github/zizmor.yaml*
  cp "$root/.github/zizmor.yaml" "$remote/.github/"
}
check_zizmor_config

check_hadolint() {
  local job=standards-hadolint
  assert_contains "$job says to fix Dockerfile finding" "$(stated_text standards-hadolint)" 'Fix the Dockerfile finding'
  printf 'FROM ubuntu:latest\n' >"$consumer/Dockerfile"
  expect_job_fails 'floating latest base image' 'Dockerfile' "$job" Dockerfile
  printf 'FROM ubuntu:24.04\n' >"$consumer/Dockerfile"
  expect_stated_fix_passes 'pinned versioned base image' "$job" Dockerfile
}
check_hadolint

[[ $FAILED -eq 0 ]] || exit 1
