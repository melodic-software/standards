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
new_hook_consumer "$work"

cp "$root/.github/zizmor.yaml" "$remote/.github/"

add_stand_in zizmor '! grep -Hn "pull_request_target" "${@: -1}"'
add_language_stand_ins
add_stand_in lychee '
excludes=()
while [[ $# -gt 0 ]]; do
  case "$1" in
    --config)
      if [[ -f "$2" ]]; then
        while IFS= read -r pat; do
          [[ -z "$pat" ]] || excludes+=("$pat")
        done < <(sed -n "s/.*exclude_path *= *\[\"\([^\"]*\)\"\].*/\1/p" "$2")
      fi
      shift 2
      ;;
    --exclude-path)
      excludes+=("$2")
      shift 2
      ;;
    --) shift; break ;;
    -*) shift ;;
    *) break ;;
  esac
done
fail=0
for f in "$@"; do
  skip=0
  for ex in "${excludes[@]}"; do
    [[ "$f" =~ $ex ]] && skip=1 && break
  done
  ((skip)) && continue
  if grep -Hn "missing-file\.md" "$f"; then fail=1; fi
done
exit "$fail"
'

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

check_lint_awk() {
  local job=standards-lint-awk
  assert_contains "$job says to correct the syntax" "$(stated_text standards-lint-awk)" 'Correct the Awk syntax at each file:line'
  mkdir -p "$consumer/lib"
  printf 'function double(n) {\n  return n * 2\n}\n' >"$consumer/lib/double.awk"
  printf '{ total += $1 }\nEND { print total\n' >"$consumer/sum.awk"
  expect_job_fails 'a missing brace behind a valid file' 'sum.awk:2: ' "$job" lib/double.awk sum.awk
  printf '{ total += $1 }\nEND { print total }\n' >"$consumer/sum.awk"
  expect_stated_fix_passes 'the missing brace' "$job" lib/double.awk sum.awk
  printf 'BEGIN { while ((getline line < "names.txt") > 0) print line; system("exit 1") }\n' >"$consumer/sum.awk"
  expect_stated_fix_passes 'a program that reads files and starts others, without running it' "$job" sum.awk
}
if command -v gawk >/dev/null 2>&1; then
  check_lint_awk
else
  skip_case 'gawk not installed'
fi

write_unit() {
  printf '%s\n' '[Unit]' 'Description=Test' '[Service]' "${@:2}" >"$consumer/$1"
}

check_lint_systemd() {
  local job=standards-lint-systemd
  assert_contains "$job says to correct the setting" "$(stated_text standards-lint-systemd)" 'Correct the setting or section that systemd-analyze names'
  mkdir -p "$consumer/other"
  write_unit other/app.service 'Restrat=always' 'ExecStart=/bin/true'
  expect_job_fails 'an unknown setting' 'app.service:4: Unknown key' "$job" other/app.service
  write_unit app.service 'Restart=always' 'ExecStart=/bin/true'
  expect_job_fails 'an unknown setting behind a valid unit of the same name' 'app.service:4: Unknown key' "$job" app.service other/app.service
  write_unit other/app.service 'Restart=always' 'ExecStart=/bin/true'
  expect_stated_fix_passes 'the right name of the setting' "$job" app.service other/app.service
  write_unit app.service 'ExecStart=/opt/not-on-this-machine'
  expect_stated_fix_passes 'a program that this machine does not have' "$job" app.service
}
if [[ $(uname -s) == Linux ]] && command -v systemd-analyze >/dev/null 2>&1; then
  check_lint_systemd
else
  skip_case 'systemd-analyze not installed'
fi

check_lint_toml() {
  local job=standards-lint-toml
  assert_contains "$job says to correct the TOML" "$(stated_text standards-lint-toml)" 'Correct the TOML at each file:line:column above'
  printf 'ports = [\n' >"$consumer/settings.toml"
  expect_job_fails 'a missing bracket' 'settings.toml:' "$job" settings.toml
  printf 'ports = [1]\n' >"$consumer/settings.toml"
  expect_stated_fix_passes 'the missing bracket' "$job" settings.toml
}
check_lint_toml

check_gdscript() {
  local job=standards-format-gdscript
  assert_contains "$job says to run gdformat" "$(stated_text standards-format-gdscript)" "Run 'gdformat <file>'"
  printf 'class_name Player\n\n\nfunc run( ):\n\tpass\n' >"$consumer/player.gd"
  expect_job_fails 'a space that gdformat removes' 'player.gd' "$job" player.gd
  printf 'class_name Player\n\n\nfunc run():\n\tpass\n' >"$consumer/player.gd"
  expect_stated_fix_passes 'the file as gdformat writes it' "$job" player.gd

  job=standards-lint-gdscript
  assert_contains "$job says to fix the code" "$(stated_text standards-lint-gdscript)" 'Fix the code at each file:line above'
  printf 'class_name player\n' >"$consumer/player.gd"
  expect_job_fails 'a class name in lower case' 'player.gd:1' "$job" player.gd
  printf 'class_name Player\n' >"$consumer/player.gd"
  expect_stated_fix_passes 'a class name in PascalCase' "$job" player.gd

  printf '{ "checks": { "staticAnalysis": { "tools": { "gdscript": { "exclude": [\n  { "glob": "player.gd", "rules": "class-name", "reason": "a captured file" }] } } } } }\n' \
    >"$consumer/automation.json"
  for job in standards-format-gdscript standards-lint-gdscript; do
    expect_job_fails 'a misspelled rule key, with what this hook does with a rule' \
      'This hook ignores an entry with "rule" and applies every rule to its files' "$job" player.gd
  done
  printf '{ "checks": {} }\n' >"$consumer/automation.json"
}
check_gdscript

check_lint_sql() {
  local job=standards-lint-sql
  printf 'SELECT id  FROM users\n' >"$consumer/users.sql"
  expect_job_fails 'two spaces' 'users.sql' "$job" users.sql
  assert_contains "$job says how to fix it" "$(stated_text standards-lint-sql)" "Run 'sqruff fix <file>'"
  printf 'SELECT id FROM users\n' >"$consumer/users.sql"
  expect_stated_fix_passes 'one space' "$job" users.sql
  {
    printf 'SELECT id  FROM users\n;\n'
    printf -- '-- a note\n%.0s' {1..2500}
  } >"$consumer/large.sql"
  expect_job_fails 'two spaces in a file over the default size limit of sqruff' 'large.sql' "$job" large.sql
  rm "$consumer/large.sql"
}
check_lint_sql

check_lychee_offline() {
  local job=standards-lychee-offline
  assert_contains "$job says to fix broken link" "$(stated_text standards-lychee-offline)" 'Fix the broken local link or anchor'
  printf '# Target\n' >"$consumer/target.md"
  printf '# Guide\n\nSee [broken](missing-file.md).\n' >"$consumer/guide.md"
  expect_job_fails 'broken local markdown link' 'missing-file.md' "$job" guide.md
  printf '# Guide\n\nSee [valid](target.md).\n' >"$consumer/guide.md"
  expect_stated_fix_passes 'valid local markdown link' "$job" guide.md

  mkdir -p "$consumer/fixtures/bad"
  printf '# Bad\n\nSee [broken](missing-file.md).\n' >"$consumer/fixtures/bad/broken.md"
  printf '{ "checks": { "runChecks": { "lycheeOfflineExclude": "fixtures/bad" } } }\n' >"$consumer/automation.json"
  expect_stated_fix_passes 'path excluded by automation.json lycheeOfflineExclude' "$job" fixtures/bad/broken.md
  printf '{ "checks": {} }\n' >"$consumer/automation.json"

  printf 'exclude_path = ["fixtures/bad"]\n' >"$consumer/lychee.toml"
  expect_stated_fix_passes 'path excluded by consumer lychee.toml merged over standards' "$job" fixtures/bad/broken.md
  rm -f "$consumer/lychee.toml"

  printf '{\n' >"$consumer/automation.json"
  run_job "$job" guide.md
  assert_exit "$job fails closed on malformed automation.json" 1 "$rc"
  assert_contains "$job explains malformed automation.json" "$out" 'does not parse'

  printf '{ "checks": { "runChecks": { "lycheeOfflineExclude": ["fixtures/bad"] } } }\n' >"$consumer/automation.json"
  run_job "$job" guide.md
  assert_exit "$job fails closed on wrong-type lycheeOfflineExclude" 1 "$rc"
  assert_contains "$job explains wrong-type lycheeOfflineExclude" "$out" 'wrong type'

  printf '{ "checks": { "runChecks": "invalid" } }\n' >"$consumer/automation.json"
  run_job "$job" guide.md
  assert_exit "$job fails closed on non-object runChecks" 1 "$rc"
  assert_contains "$job explains non-object runChecks" "$out" 'other than an object'
  printf '{ "checks": {} }\n' >"$consumer/automation.json"
}
check_lychee_offline

check_pre_push_shellcheck() {
  local job=standards-pre-push-shellcheck repo="$work/pre-push-sc" origin_bare="$work/pre-push-origin.git"
  assert_contains "$job says to fix ShellCheck finding" "$(stated_text standards-pre-push-shellcheck)" 'Fix the ShellCheck finding'
  if ! command -v shellcheck >/dev/null 2>&1; then
    skip_case 'shellcheck not installed'
    return 0
  fi

  if command -v lefthook >/dev/null 2>&1; then
    local val_repo="$work/validate-pre-push-extras"
    make_repo "$val_repo"
    cp "$root"/components/lefthook/*.yaml "$val_repo/"
    printf 'extends:\n  - pre-push-extras.yaml\n' >"$val_repo/lefthook.yml"
    (cd "$val_repo" && lefthook validate >/dev/null 2>&1)
    assert_exit 'lefthook validate accepts components/lefthook/pre-push-extras.yaml' 0 "$?"
  fi

  git init -q --bare "$origin_bare"
  make_repo "$repo"
  git -C "$repo" remote add origin "$origin_bare"
  printf '#!/usr/bin/env bash\nset -euo pipefail\necho "base"\n' >"$repo/unchanged.sh"
  chmod +x "$repo/unchanged.sh"
  git -C "$repo" add -A
  git -C "$repo" commit -q -m "seed"
  base_sha="$(git -C "$repo" rev-parse HEAD)"
  git -C "$repo" push -q origin HEAD:refs/heads/main

  printf '#!/usr/bin/env bash\nf() {\n  return 0\n  echo "dead"\n}\nf\n' >"$repo/dataflow.sh"
  chmod +x "$repo/dataflow.sh"
  git -C "$repo" add dataflow.sh
  git -C "$repo" commit -q -m "add unreachable command"
  tip_sha="$(git -C "$repo" rev-parse HEAD)"

  out="$(cd "$repo" && env -u GITHUB_ACTIONS CLAUDECODE=1 sh "$remote/.lefthook/pre-push/standards-pre-push-shellcheck.sh" origin <<<"refs/heads/main $tip_sha refs/heads/main $base_sha" 2>&1)"
  rc=$?
  assert_nonzero "$job catches SC2317 dataflow finding on branch-changed shell file" "$rc"
  assert_contains "$job reports SC2317 on dataflow.sh" "$out" 'SC2317'

  out="$(cd "$repo" && env -u GITHUB_ACTIONS CLAUDECODE=1 sh "$remote/.lefthook/pre-push/standards-pre-push-shellcheck.sh" origin <<<"(delete) 0000000000000000000000000000000000000000 refs/heads/old $base_sha" 2>&1)"
  rc=$?
  assert_exit "$job skips checked-out HEAD on deletion-only push" 0 "$rc"

  rm -f "$repo/dataflow.sh"
  out="$(cd "$repo" && env -u GITHUB_ACTIONS CLAUDECODE=1 sh "$remote/.lefthook/pre-push/standards-pre-push-shellcheck.sh" origin <<<"refs/heads/main $tip_sha refs/heads/main $base_sha" 2>&1)"
  rc=$?
  assert_nonzero "$job checks pushed tip even after unstaged working-tree deletion" "$rc"
  assert_contains "$job still reports SC2317 after unstaged deletion" "$out" 'SC2317'
  git -C "$repo" checkout -q -- dataflow.sh

  git -C "$repo" checkout -q -b other-branch "$base_sha"
  mkdir -p "$repo/.lefthook"
  printf 'printf executed >"%s/untrusted-ran"\n' "$work" >"$repo/.lefthook/shellcheck-sources.sh"
  printf '#!/usr/bin/env bash\ng() {\n  exit 0\n  echo "unreachable"\n}\ng\n' >"$repo/other-only.sh"
  chmod +x "$repo/other-only.sh"
  git -C "$repo" add .lefthook/shellcheck-sources.sh other-only.sh
  git -C "$repo" commit -q -m "other branch finding"
  other_tip="$(git -C "$repo" rev-parse HEAD)"
  git -C "$repo" checkout -q main
  out="$(cd "$repo" && env -u GITHUB_ACTIONS CLAUDECODE=1 sh "$remote/.lefthook/pre-push/standards-pre-push-shellcheck.sh" origin <<<"refs/heads/other-branch $other_tip refs/heads/other-branch $base_sha" 2>&1)"
  rc=$?
  assert_nonzero "$job checks pushed non-HEAD branch absent from working tree" "$rc"
  assert_contains "$job reports SC2317 on non-HEAD branch script" "$out" 'SC2317'
  assert_file_absent "$job does not execute shellcheck-sources.sh from un-checked-out ref" "$work/untrusted-ran"

  printf '#!/usr/bin/env bash\nf() {\n  return 0\n}\nf\n' >"$repo/dataflow.sh"
  mkdir -p "$repo/.lefthook" "$repo/gen"
  printf 'export GEN_VAL=1\n' >"$repo/gen/untracked.sh"
  printf '# shellcheck shell=sh\nmkdir -p "$1/gen" && cp gen/untracked.sh "$1/gen/untracked.sh"\n' >"$repo/.lefthook/shellcheck-sources.sh"
  printf '#!/usr/bin/env bash\n# shellcheck source=gen/untracked.sh\n. gen/untracked.sh\necho "$GEN_VAL"\n' >"$repo/uses-gen.sh"
  chmod +x "$repo/uses-gen.sh"
  git -C "$repo" add dataflow.sh .lefthook/shellcheck-sources.sh uses-gen.sh
  git -C "$repo" commit -q -m "remove unreachable command and source untracked helper"
  tip_sha="$(git -C "$repo" rev-parse HEAD)"

  out="$(cd "$repo" && env -u GITHUB_ACTIONS CLAUDECODE=1 sh "$remote/.lefthook/pre-push/standards-pre-push-shellcheck.sh" origin <<<"refs/heads/main $tip_sha refs/heads/main $base_sha" 2>&1)"
  rc=$?
  assert_exit "$job passes after stated fix and resolves untracked sources from checked-out root" 0 "$rc"
  rm -rf "$repo/gen" "$repo/.lefthook"

  out="$(cd "$repo" && env -u GITHUB_ACTIONS CLAUDECODE=1 sh "$remote/.lefthook/pre-push/standards-pre-push-shellcheck.sh" origin <<<"refs/heads/main $tip_sha refs/heads/main $tip_sha" 2>&1)"
  rc=$?
  assert_exit "$job passes when no shell files changed in push range" 0 "$rc"

  local no_sc="$work/no-sc-bin" tool
  mkdir -p "$no_sc"
  for tool in bash cat git grep head mktemp rm sed sh sort tr xargs; do
    if command -v "$tool" >/dev/null 2>&1; then
      printf '#!/bin/sh\nexec "%s" "$@"\n' "$(command -v "$tool")" >"$no_sc/$tool"
      chmod +x "$no_sc/$tool"
    fi
  done
  out="$(cd "$repo" && env -u GITHUB_ACTIONS CLAUDECODE=1 PATH="$no_sc" /bin/sh "$remote/.lefthook/pre-push/standards-pre-push-shellcheck.sh" origin <<<"refs/heads/main $tip_sha refs/heads/main $base_sha" 2>&1)"
  rc=$?
  assert_exit "$job fails an agent when shellcheck is missing" 1 "$rc"
  assert_contains "$job gives push skip command to agent" "$out" 'git -c checks.skipmissing=shellcheck push'
  out="$(cd "$repo" && env -u GITHUB_ACTIONS -u CLAUDECODE -u AI_AGENT PATH="$no_sc" /bin/sh "$remote/.lefthook/pre-push/standards-pre-push-shellcheck.sh" origin <<<"refs/heads/main $tip_sha refs/heads/main $base_sha" 2>&1)"
  rc=$?
  assert_exit "$job fails for a person too when shellcheck is missing" 1 "$rc"
  assert_contains "$job tells a person what to install" "$out" 'FAIL: shellcheck missing. Install: '
}
check_pre_push_shellcheck

[[ $FAILED -eq 0 ]] || exit 1
