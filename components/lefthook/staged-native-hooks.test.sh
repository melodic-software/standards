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

check_zizmor_overlay() {
  local job=standards-zizmor workflows="$consumer/.github/workflows"
  if [[ "$(command -v zizmor)" == "$work/bin/zizmor" ]]; then
    skip_case 'the zizmor stand-in reads no configuration'
    return
  fi
  printf 'name: Reviewed\non:\n  workflow_run:\n    workflows: [CI]\n    types: [completed]\npermissions: {}\njobs:\n  call:\n    uses: melodic-software/ci-workflows/.github/workflows/verify-trigger.yml@main\n' \
    >"$workflows/reviewed.yml"
  printf 'name: Token\non: push\npermissions: {}\njobs:\n  a:\n    runs-on: ubuntu-24.04\n    steps:\n      - id: app-token\n        uses: actions/create-github-app-token@v3\n        with:\n          app-id: 1\n          private-key: x\n          owner: melodic-software\n' \
    >"$workflows/token.yml"
  expect_job_fails 'a workflow_run trigger without an ignore' 'dangerous-triggers' "$job" .github/workflows/reviewed.yml
  expect_job_fails 'an unscoped App token without an ignore' 'github-app' "$job" .github/workflows/token.yml

  printf 'rules:\n  dangerous-triggers:\n    ignore:\n      # why: https://example.com\n      - reviewed.yml:3\n  github-app:\n    ignore:\n      - token.yml#app-token\n' \
    >"$consumer/.github/zizmor.yaml"
  expect_stated_fix_passes 'ignores of the repository added to the shared rules' "$job" .github/workflows/reviewed.yml .github/workflows/token.yml
  cp "$workflows/reviewed.yml" "$workflows/unlisted.yml"
  expect_job_fails 'the same trigger in a workflow without an ignore' 'unlisted.yml' "$job" .github/workflows/unlisted.yml

  mv "$consumer/.github/zizmor.yaml" "$consumer/.github/zizmor-local.yaml"
  cp "$root/.github/zizmor.yaml" "$consumer/.github/"
  expect_stated_fix_passes 'zizmor-local.yaml beside a complete configuration' "$job" .github/workflows/reviewed.yml .github/workflows/token.yml
  rm "$consumer/.github/zizmor-local.yaml"
  expect_job_fails 'a complete configuration alone' 'dangerous-triggers' "$job" .github/workflows/reviewed.yml
  rm "$consumer/.github/zizmor.yaml" "$workflows"/{reviewed,token,unlisted}.yml
}
check_zizmor_overlay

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
