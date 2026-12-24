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

check_hadolint() {
  local job=standards-hadolint
  assert_contains "$job says to fix Dockerfile finding" "$(stated_text standards-hadolint)" 'Fix the Dockerfile finding'
  printf 'FROM ubuntu:latest\n' >"$consumer/Dockerfile"
  expect_job_fails 'floating latest base image' 'Dockerfile' "$job" Dockerfile
  printf 'FROM ubuntu:24.04\n' >"$consumer/Dockerfile"
  expect_stated_fix_passes 'pinned versioned base image' "$job" Dockerfile
}
check_hadolint

check_guardrails_dedupe_secrets() {
  local dedupe_repo="$work/dedupe"
  make_repo "$dedupe_repo"
  local sl='/'
  local fake_pat
  fake_pat="ghp_$(printf 'B%.0s' {1..36})"
  local fake_path="${sl}home${sl}alice${sl}projects${sl}demo${sl}main.sh"
  printf 'token=%s\n' "$fake_pat" >"$dedupe_repo/secret.txt"
  git -C "$dedupe_repo" add secret.txt
  (cd "$dedupe_repo" && GUARDRAILS_DEDUPE_SECRETS=1 bash "$root/components/lefthook/guardrails/pre-commit-content.sh" >/dev/null 2>&1)
  assert_exit 'GUARDRAILS_DEDUPE_SECRETS=1 skips duplicate body secret scan (owned by standards-gitleaks)' 0 "$?"
  printf 'path=%s\n' "$fake_path" >"$dedupe_repo/path.txt"
  git -C "$dedupe_repo" add path.txt
  (cd "$dedupe_repo" && GUARDRAILS_DEDUPE_SECRETS=1 bash "$root/components/lefthook/guardrails/pre-commit-content.sh" >/dev/null 2>&1)
  assert_exit 'GUARDRAILS_DEDUPE_SECRETS=1 still blocks machine-specific paths' 1 "$?"

  local push_repo="$work/dedupe-push"
  make_repo "$push_repo"
  local base_sha head_sha
  base_sha="$(git -C "$push_repo" rev-parse HEAD)"
  printf 'token=%s\n' "$fake_pat" >"$push_repo/leaked.txt"
  git -C "$push_repo" add leaked.txt
  git -C "$push_repo" commit -q -m 'add fake pat' --no-verify
  head_sha="$(git -C "$push_repo" rev-parse HEAD)"
  (cd "$push_repo" && printf 'refs/heads/main %s refs/heads/main %s\n' "$head_sha" "$base_sha" |
    GUARDRAILS_DEDUPE_SECRETS=1 bash "$root/components/lefthook/guardrails/pre-push-content.sh" origin https://example.invalid/repo.git >/dev/null 2>&1)
  assert_exit 'pre-push ignores GUARDRAILS_DEDUPE_SECRETS=1 and still blocks a fake PAT' 1 "$?"
}
check_guardrails_dedupe_secrets

[[ $FAILED -eq 0 ]] || exit 1
