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
  assert_contains "$job says to fix jq syntax" "$(stated_text standards-lint-jq)" 'Correct the jq syntax or the JSON at each line above'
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

check_json_lines() {
  local job=standards-lint-jq record
  for record in '{"id": 2' "{'id': 2}" '{"id": 2} {"id": 3}' '' 01 '{"id": NaN}' '[1.]' '[-Infinity]'; do
    printf '{"id": 1}\n%s\n{"id": 4}\n' "$record" >"$consumer/records.jsonl"
    expect_job_fails "the broken record '$record'" 'records.jsonl:2: ' "$job" records.jsonl
  done
  printf '%s\n' '{"id": 1}' '{"id": "NaN, 01 and \" 1."}' '[-0.5e+3, true, null, {}]' >"$consumer/records.jsonl"
  printf '{"id": 2}\r\n["three"]' >>"$consumer/records.jsonl"
  expect_stated_fix_passes 'one JSON value on each line' "$job" records.jsonl
  printf '\n' >"$consumer/records.jsonl"
  expect_job_fails 'a file that holds only a line break' 'records.jsonl:1: ' "$job" records.jsonl
  : >"$consumer/empty.jsonl"
  expect_stated_fix_passes 'a file without a record' "$job" empty.jsonl
}
check_json_lines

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

  mkdir -p "$consumer/.github/ISSUE_TEMPLATE"
  printf -- '---\nname: Bug\nlabels: run:implement\n---\n\n_No response_\n' \
    >"$consumer/.github/ISSUE_TEMPLATE/bug.md"
  expect_job_fails 'Markdown issue template banned literals' 'issue-empty-sentinel' \
    "$job" .github/ISSUE_TEMPLATE/bug.md
  assert_contains "$job also flags run:implement in Markdown issue template" "$out" 'issue-form-run-implement'
  printf -- '---\nname: Bug\ntype: Bug\n---\n\n## Summary\n' \
    >"$consumer/.github/ISSUE_TEMPLATE/bug.md"
  expect_stated_fix_passes 'clean Markdown issue template' "$job" .github/ISSUE_TEMPLATE/bug.md

  printf '{ "checks": {} }\n' >"$consumer/automation.json"
}
check_literal_ban

check_zizmor() {
  local job=standards-zizmor
  assert_contains "$job says to fix workflow security finding" "$(stated_text standards-zizmor)" 'Fix the workflow security finding'
  mkdir -p "$consumer/.github/workflows"
  printf 'name: Risk\non: pull_request_target\npermissions: {}\njobs:\n  a:\n    runs-on: ubuntu-24.04\n    steps:\n      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1\n        with:\n          ref: ${{ github.event.pull_request.head.sha }}\n' \
    >"$consumer/.github/workflows/risk.yml"
  expect_job_fails 'dangerous pull_request_target checkout' 'risk.yml' "$job" .github/workflows/risk.yml
  printf 'name: Safe\non: pull_request\npermissions: {}\njobs:\n  a:\n    runs-on: ubuntu-24.04\n    permissions:\n      contents: read\n    steps:\n      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1\n        with:\n          persist-credentials: false\n' \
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

  printf 'BEGIN { total += 1; print undefinedfn(3) }\n' >"$consumer/call.awk"
  expect_job_fails 'a call of a function that no file defines' \
    'call.awk: function undefinedfn is called but no tracked .awk file defines it' "$job" lib/double.awk call.awk
  printf '# function undefinedfn(n)\nBEGIN { print "function undefinedfn(n)" }\n' >"$consumer/lib/text.awk"
  expect_job_fails 'a call of a function that another file names only in a comment and a string' 'function undefinedfn' "$job" call.awk
  printf 'BEGIN { total += 1; print double(3) }\n' >"$consumer/call.awk"
  expect_stated_fix_passes 'a call of a function that another tracked file defines' "$job" call.awk
  printf '@namespace "text"\nfunction trim(s) {\n  return s\n}\n' >"$consumer/lib/text.awk"
  printf 'BEGIN { print text::trim("a") }\n' >"$consumer/call.awk"
  expect_stated_fix_passes 'a call of a function in the namespace of another file' "$job" call.awk
  printf 'BEGIN { print trim("a") }\n' >"$consumer/call.awk"
  expect_job_fails 'a call that leaves out the namespace' 'function trim' "$job" call.awk
}
if command -v gawk >/dev/null 2>&1; then
  check_lint_awk
else
  skip_case 'gawk not installed'
fi

write_unit() {
  printf '%s\n' '[Unit]' 'Description=Test' '[Service]' "${@:2}" >"$consumer/$1"
}

write_drop_in() {
  mkdir -p "$consumer/${1%/*}"
  printf '%s\n' "${@:2}" >"$consumer/$1"
}

check_systemd_drop_ins() {
  local job="$1" kind section key unit drop_in
  mkdir -p "$consumer/units"
  write_unit units/api.service 'ExecStart=/bin/true'
  printf '%s\n' '[Socket]' 'ListenStream=/run/api.sock' >"$consumer/units/api.socket"
  printf '%s\n' '[Timer]' 'OnCalendar=daily' >"$consumer/units/api.timer"
  printf '%s\n' '[Slice]' 'MemoryHigh=1G' >"$consumer/units/api.slice"
  for kind in 'service|Service|MemoryMax=1G' 'socket|Socket|Backlog=5' 'timer|Timer|AccuracySec=1s' 'slice|Slice|MemoryMax=1G'; do
    IFS='|' read -r kind section key <<<"$kind"
    for unit in units/api vendor/shipped; do
      drop_in="$unit.$kind.d/limits.conf"
      write_drop_in "$drop_in" "[$section]" "$key" 'Wrnog=1'
      expect_job_fails "an unknown setting in only a staged drop-in of $unit.$kind" "$drop_in:3: Unknown key" "$job" "$drop_in"
      write_drop_in "$drop_in" "[$section]" "${key%%=*}=banana"
      expect_job_fails "a wrong value in only a staged drop-in of $unit.$kind" "$drop_in:2: " "$job" "$drop_in"
      write_drop_in "$drop_in" "[$section]" "$key"
      expect_stated_fix_passes "a right drop-in of $unit.$kind" "$job" "$drop_in"
    done
  done

  drop_in=units/api.service.d/limits.conf
  write_drop_in "$drop_in" '[Service]' 'Wrnog=1'
  expect_job_fails 'an unknown setting in a drop-in of a staged unit' "$drop_in:2: Unknown key" "$job" units/api.service
  run_job "$job" units/api.service "$drop_in"
  assert_eq "$job reports a drop-in and its unit once" 1 "$(grep -c Wrnog <<<"$out")"
  write_drop_in "$drop_in" '[Service]' 'ExecStart=/bin/false'
  expect_job_fails 'a second command, which only the unit and its drop-in hold together' 'more than one ExecStart=' "$job" "$drop_in"
  write_drop_in "$drop_in" '[Service]' 'ExecStart=' 'ExecStart=/bin/false'
  expect_stated_fix_passes 'a drop-in that replaces the command' "$job" "$drop_in"

  write_unit units/job@.service 'ExecStart=/bin/true'
  for unit in units/job@.service units/job@one.service units/api-.service 'un|it&s/api.service' units/service; do
    drop_in="$unit.d/limits.conf"
    write_drop_in "$drop_in" '[Service]' 'MemoryMax=banana'
    expect_job_fails "a wrong value in $drop_in" "$drop_in:2: Invalid memory limit" "$job" "$drop_in"
    write_drop_in "$drop_in" '[Service]' 'MemoryMax=1G'
    expect_stated_fix_passes "a right value in $drop_in" "$job" "$drop_in"
  done

  drop_in='units/a b.service.d/limits.conf'
  write_drop_in "$drop_in" '[Service]' 'MemoryMax=1G'
  expect_job_fails 'a drop-in of a name that systemd refuses' "$drop_in: systemd-analyze judged no unit" "$job" "$drop_in"
  write_drop_in units/service.d/limits.conf '[Service]' 'MemoryMax=banana'
  expect_stated_fix_passes 'a wrong value in a drop-in of every service that is not staged' "$job" units/api.service
}

check_systemd_globs() {
  local staged
  for staged in api.service.d/a.conf units/api.socket.d/a.conf units/deep/api.timer.d/a.conf units/api.slice.d/a.conf service.d/a.conf units/service.d/a.conf slice.d/a.conf; do
    write_drop_in "$staged" '[Unit]' 'Wrnog=1'
  done
  printf '%s\n' '[Slice]' 'MemoryHigh=1G' >"$consumer/units/api.slice"
  cp "$root/components/lefthook/pipeline.yaml" "$consumer/pipeline.yaml"
  printf 'glob_matcher: doublestar\nextends: [pipeline.yaml]\n' >"$consumer/lefthook.yml"
  mkdir -p "$consumer/.lefthook/pre-commit"
  printf '#!/bin/sh\nprintf "checked %%s\\n" "$@"\n' >"$consumer/.lefthook/pre-commit/standards-lint-systemd.sh"
  git -C "$consumer" add -A
  out="$(cd "$consumer" && lefthook run pre-commit --job standards-lint-systemd --no-auto-install 2>&1)"
  for staged in units/api.slice api.service.d/a.conf units/api.socket.d/a.conf units/deep/api.timer.d/a.conf units/api.slice.d/a.conf service.d/a.conf units/service.d/a.conf slice.d/a.conf; do
    assert_contains "a staged $staged starts standards-lint-systemd" "$out" "checked $staged"
  done
  rm -r "$consumer"/{lefthook.yml,pipeline.yaml,.lefthook,units,service.d,slice.d,api.service.d}
}
if command -v lefthook >/dev/null 2>&1; then
  check_systemd_globs
else
  skip_case 'lefthook not installed'
fi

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

  write_unit web.service 'Restrat=always' 'ExecStart=/bin/true'
  printf '%s\n' '[Socket]' 'ListenStream=/run/web.sock' >"$consumer/web.socket"
  expect_stated_fix_passes 'an unknown setting in a unit that is not staged' "$job" web.socket
  printf '%s\n' '[Socket]' 'Listen=/run/web.sock' 'ListenStream=/run/web.sock' >"$consumer/web.socket"
  expect_job_fails 'an unknown setting beside one in a unit that is not staged' 'web.socket:2: Unknown key' "$job" web.socket
  assert_not_contains "$job leaves out the unit that is not staged" "$out" 'web.service'
  write_unit worker@.service 'Type=oneshot'
  expect_job_fails 'a template without a command, which systemd-analyze names as an instance' '.service: Service has no ExecStart=' "$job" worker@.service

  printf '%s\n' '[Slice]' 'MemoryHigh=1G' >"$consumer/agent-interactive.slice"
  expect_stated_fix_passes 'a valid slice unit' "$job" agent-interactive.slice
  printf '%s\n' '[Slice]' 'MemoryHighX=1G' >"$consumer/agent-interactive.slice"
  expect_job_fails 'an unknown setting in a slice unit' 'agent-interactive.slice:2: Unknown key' "$job" agent-interactive.slice

  check_systemd_drop_ins "$job"

  local stand_in="$work/broken-systemd" failure message
  mkdir "$stand_in"
  for failure in '1|Failed to initialize manager: No medium found' '1|Failed to setup working directory: No space left on device' '1|' \
    '127|systemd-analyze: error while loading shared libraries: libsystemd-shared.so'; do
    message="${failure#*|}"
    printf '#!/bin/sh\necho "%s"\nexit %s\n' "$message" "${failure%%|*}" >"$stand_in/systemd-analyze"
    chmod +x "$stand_in/systemd-analyze"
    PATH="$stand_in:$PATH" expect_job_fails 'a systemd-analyze that judged no unit' "judged no unit (exit ${failure%%|*}): ${message:-no message}" "$job" web.socket
  done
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

[[ $FAILED -eq 0 ]] || exit 1
