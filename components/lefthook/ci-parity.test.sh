#!/usr/bin/env bash
set -uo pipefail
root="$(git rev-parse --show-toplevel)"
# shellcheck source=harness/shell/lib.sh
source "$root/harness/shell/lib.sh"
# shellcheck source=components/lefthook/lib/stated-fix-helpers.sh
source "$root/components/lefthook/lib/stated-fix-helpers.sh"

for tool in ast-grep jq lefthook node yamllint; do
  command -v "$tool" >/dev/null 2>&1 || skip_suite "$tool not installed"
done

work="$(mktemp -d)" || exit 2
trap 'rm -rf "$work"' EXIT
new_hook_consumer "$work"
add_language_stand_ins

write_settings() {
  printf '{ "checks": %s }\n' "$1" >"$consumer/automation.json"
}

check_yamllint() {
  local job=standards-yamllint text value
  text="$(stated_text standards-yamllint)"
  assert_contains "$job says to quote" "$text" \
    "contains ': ' or starts with a character such as [, {, *, &, @ or % needs quotes"
  for value in 'read: this' '[draft' '{draft' '*draft' '&draft *' '@owner' '%d'; do
    printf 'title: %s\n' "$value" >"$consumer/config.yml"
    expect_job_fails "the bare value $value" 'config.yml:' "$job" config.yml
    printf 'title: "%s"\n' "$value" >"$consumer/config.yml"
    expect_stated_fix_passes "the quoted value $value" "$job" config.yml
  done
  printf 'steps:\n  - one\n - two\n' >"$consumer/config.yml"
  expect_job_fails 'a wrong indent' 'config.yml:3:2: [error] syntax error' "$job" config.yml
  printf 'steps:\n  - one\n  - two\n' >"$consumer/config.yml"
  expect_stated_fix_passes 'the right indent' "$job" config.yml

  printf 'one: 1\none: 2\n' >"$consumer/config.yml"
  expect_job_fails 'a duplicate key, which is valid syntax' 'config.yml:2:1: [error] duplication of key "one"' "$job" config.yml
  printf 'one: yes\n' >"$consumer/config.yml"
  expect_job_fails 'a finding of level warning, which CI counts too' 'config.yml:1:6: [warning]' "$job" config.yml
  printf 'extends: default\nrules:\n  truthy: disable\n' >"$consumer/.yamllint.yaml"
  expect_job_fails 'a rule that the repository switched off in its own file' 'config.yml:1:6: [warning]' "$job" config.yml
  rm "$consumer/.yamllint.yaml"
  printf 'one: true\n' >"$consumer/config.yml"
  expect_stated_fix_passes 'true instead of yes' "$job" config.yml

  assert_contains "$job says where a template is excluded" "$text" \
    'add { "glob": "<path>", "reason": "<why>" } to checks.staticAnalysis.tools.yamllint.exclude in automation.json'
  mkdir -p "$consumer/deep/folder" "$consumer/fixtures"
  printf '{{ if .work -}}\none: 1\n{{ end -}}\n' |
    tee "$consumer/deep/folder/modify_a b.yml" >"$consumer/fixtures/broken.yml"
  expect_job_fails 'a template' 'deep/folder/modify_a b.yml:' "$job" config.yml 'deep/folder/modify_a b.yml'
  write_settings '{ "staticAnalysis": { "tools": { "yamllint": { "exclude": [
    { "glob": "**/modify_*.yml", "reason": "a template" }] } } } }'
  expect_stated_fix_passes 'an excluded template' "$job" config.yml 'deep/folder/modify_a b.yml'
  expect_stated_fix_passes 'only excluded files' "$job" 'deep/folder/modify_a b.yml'
  expect_stated_fix_passes 'a folder that CI leaves out' "$job" fixtures/broken.yml
  printf 'one: yes\n' >"$consumer/config.yml"
  write_settings '{ "staticAnalysis": { "tools": { "yamllint": { "exclude": [
    { "glob": "config.yml", "rule": "truthy", "reason": "a captured file" }] } } } }'
  expect_job_fails 'a file with one rule excluded, still read with every rule' 'config.yml:1:6: [warning]' "$job" config.yml
  write_settings '{ "staticAnalysis": { "tools": { "yamllint": { "exclude": [
    { "glob": "config.yml", "rules": "truthy", "reason": "a captured file" }] } } } }'
  expect_job_fails 'a misspelled rule key, with what this hook does with a rule' \
    'This hook ignores an entry with "rule" and applies every rule to its files' "$job" config.yml
  write_settings '{}'
  printf 'properties:\n  resources: []\n  resources: []\n' >"$consumer/setup.winget"
  expect_job_fails 'a duplicate key in a WinGet file' 'setup.winget:3:3: [error] duplication of key "resources"' "$job" setup.winget
  printf 'properties:\n  resources: []\n' >"$consumer/setup.winget"
  expect_stated_fix_passes 'a valid WinGet file' "$job" setup.winget
  expect_job_fails 'broken YAML under the former script name' 'deep/folder/modify_a b.yml:' standards-yaml-parse 'deep/folder/modify_a b.yml'
}
check_yamllint

check_ast_grep() {
  local job=standards-ast-grep test_rule
  assert_contains "$job says to change the code" "$(stated_text standards-ast-grep)" \
    'Change the code at a file:line above as its message says, until each count is back to the number before'
  printf 'export const isOff = (on) => on === false;\n' >"$consumer/app.js"
  expect_stated_fix_passes 'JS boolean comparison is allowed by org ast-grep rules' "$job" app.js

  test_rule="$remote/components/ast-grep/rules/test-error-js.yaml"
  cat >"$test_rule" <<'YAML'
id: test-no-debugger-js
language: JavaScript
severity: error
metadata: { gate: new-only }
message: "Remove debugger statements."
rule:
  pattern: debugger
YAML
  printf 'export const debug = () => { debugger; };\n' >"$consumer/app.js"
  expect_job_fails 'an error-severity ast-grep finding' 'app.js:1: [test-no-debugger-js]' "$job" app.js
  assert_contains "$job gives the counts" "$out" 'app.js: [test-no-debugger-js] 0 before, 1 now.'
  printf 'export const debug = () => {};\n' >"$consumer/app.js"
  expect_stated_fix_passes 'removing the error finding' "$job" app.js
  rm -f "$test_rule"
}
check_ast_grep

expect_shared_scope() {
  local job="$1" tool="$2" file="$3" content="$4"
  mkdir -p "$consumer/fixtures"
  printf '%b' "$content" | tee "$consumer/fixtures/$file" >"$consumer/$file"
  expect_stated_fix_passes 'a folder that CI leaves out' "$job" "fixtures/$file"
  expect_job_fails 'the same file elsewhere' "$file" "$job" "$file"
  write_settings '{ "staticAnalysis": { "tools": { "'"$tool"'": { "exclude": [
    { "glob": "'"$file"'", "reason": "a captured file" }] } } } }'
  expect_stated_fix_passes "a file that automation.json excludes for $tool" "$job" "$file"
  write_settings '{}'
}

check_toml() {
  local job
  for job in standards-format-toml standards-lint-toml; do
    expect_shared_scope "$job" tombi settings.toml 'ports = [\n'
  done
  printf '"" = 1\n' >"$consumer/settings.toml"
  expect_job_fails 'a finding of level warning, which CI counts too' 'settings.toml:1:1: an empty key' "$job" settings.toml
  printf '[tool.tombi.files]\nexclude = ["**/*.toml"]\n\n[tool.demo]\n"" = 1\n' >"$consumer/pyproject.toml"
  expect_job_fails 'a configuration that excludes itself, which CI still checks' 'pyproject.toml:' "$job" pyproject.toml
  rm "$consumer/pyproject.toml"
}
check_toml

check_gdscript() {
  expect_shared_scope standards-format-gdscript gdscript player.gd 'func run( ):\n\tpass\n'
  expect_shared_scope standards-lint-gdscript gdscript player.gd 'class_name player\n'
  printf 'class_name Player\n' >"$consumer/player.gd"
  printf 'max-line-length: 120\n' >"$consumer/.gdlintrc"
  expect_job_fails 'a banned .gdlintrc before gdlint runs' 'refused banned config .gdlintrc' \
    standards-lint-gdscript player.gd
  expect_job_fails 'a banned .gdlintrc before gdformat runs' 'refused banned config .gdlintrc' \
    standards-format-gdscript player.gd
  rm -f "$consumer/.gdlintrc"
  expect_stated_fix_passes 'deleting .gdlintrc lets gdlint pass' standards-lint-gdscript player.gd
  mkdir -p "$consumer/addons/demo/sub"
  printf 'class_name SubPlayer\n' >"$consumer/addons/demo/sub/player.gd"
  printf 'max-line-length: 120\n' >"$consumer/addons/demo/.gdlintrc"
  expect_job_fails 'a nested .gdlintrc in an ancestor folder' 'refused banned config addons/demo/.gdlintrc' \
    standards-lint-gdscript addons/demo/sub/player.gd
  rm -rf "$consumer/addons"
}
check_gdscript

check_sql() {
  expect_shared_scope standards-lint-sql sqruff users.sql 'SELECT id  FROM users\n'
}
check_sql

check_jq() {
  expect_shared_scope standards-lint-jq jq broken.jq '.a |\n'
}
check_jq

check_hadolint() {
  local job=standards-hadolint
  expect_shared_scope "$job" hadolint Dockerfile 'FROM ubuntu:24.04\nRUN apt-get install -y curl\n'
  printf 'failure-threshold: none\n' >"$consumer/.hadolint.yaml"
  expect_job_fails 'a file that only the configuration of the repository accepts, which CI does not read' \
    'Dockerfile' "$job" Dockerfile
  rm "$consumer/.hadolint.yaml"
}
check_hadolint

write_workflow() {
  local file="$consumer/.github/workflows/report.yml"
  mkdir -p "${file%/*}"
  printf 'on: push\njobs:\n  report:\n    timeout-minutes: 5\n    steps:\n      - run: %s\n' "$1" >"$file"
}

check_policy_ratchets() {
  local job=standards-policy-ratchets
  assert_contains "$job says to do what each line says" "$(stated_text standards-policy-ratchets)" \
    "Do what follows 'Fix:' in each line above"
  write_workflow 'echo ok # zizmor: ignore[unpinned-uses]'
  expect_job_fails 'an inline linter suppression in workflow YAML' '.github/workflows/report.yml:6: [zero-workflow-comments]' "$job"
  assert_contains "$job gives the fix" "$out" 'Fix: '

  mv "$consumer/automation.json" "$work/automation.json"
  expect_stated_fix_passes 'no automation.json' "$job"
  mv "$work/automation.json" "$consumer/"
  write_settings '{ "runChecks": { "policyRatchets": false } }'
  expect_job_fails 'the commit that switches the check off' '[zero-workflow-comments]' "$job"
  git -C "$consumer" commit -qm 'switch the check off' automation.json
  expect_stated_fix_passes 'a check that is off, as in CI' "$job"
  write_settings '{}'
  write_workflow 'bash report.sh'
  expect_stated_fix_passes 'the commands in a script' "$job"
}
check_policy_ratchets

check_editorconfig_exclude() {
  local job=standards-editorconfig tools="$work/editorconfig-tools"
  mkdir -p "$tools"
  printf '#!/bin/sh\nprintf "<%%s>" "$@"\n' >"$tools/editorconfig-checker"
  chmod +x "$tools/editorconfig-checker"
  write_settings '{ "runChecks": { "editorconfigExclude": "^vendor/  \\.dot$" } }'
  PATH="$tools:$PATH" run_job "$job" notes.md
  assert_eq "$job passes the patterns of automation.json as one expression, as CI does" \
    '<-exclude><^vendor/|\.dot$><notes.md>' "${out#*.json>}"
  write_settings '{}'
  PATH="$tools:$PATH" run_job "$job" notes.md
  assert_eq "$job passes no exclusion when automation.json has none" '<notes.md>' "${out#*.json>}"
  printf '{\n' >"$consumer/automation.json"
  PATH="$tools:$PATH" run_job "$job" notes.md
  assert_exit "$job fails when automation.json is broken" 1 "$rc"
  assert_contains "$job says how to repair automation.json" "$out" 'Fix: correct its JSON. Not a fix:'
  write_settings '{}'
}
check_editorconfig_exclude

lint_override() {
  cat <<YAML
extends: [pipeline.yaml]
pre-commit:
  jobs:
    - name: standards-pipeline
      group:
        jobs:
$1          - name: standards-lint
            group:
              jobs:
                - name: standards-max-file-lines
                  exclude: ["captured/**"]
YAML
}

group_order() {
  local repo="$work/order"
  mkdir -p "$repo"
  git init -q "$repo"
  cp "$root/components/lefthook/pipeline.yaml" "$repo/"
  lint_override "$1" >"$repo/lefthook.yml"
  (cd "$repo" && lefthook dump --format json) |
    jq -r '[."pre-commit".jobs[] | select(.name == "standards-pipeline") | .group.jobs[].name] | join(" ")'
}
assert_eq 'an override that names only standards-lint would lint before it formats, as the README says' \
  'standards-lint standards-format' "$(group_order '')"
assert_eq 'naming standards-format first keeps the order, as the README says' \
  'standards-format standards-lint' "$(group_order $'          - name: standards-format\n')"

[[ $FAILED -eq 0 ]] || exit 1
