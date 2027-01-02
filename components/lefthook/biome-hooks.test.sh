#!/usr/bin/env bash
set -uo pipefail
root="$(git rev-parse --show-toplevel)"
# shellcheck source=harness/shell/lib.sh
source "$root/harness/shell/lib.sh"
# shellcheck source=components/lefthook/lib/standards-remote.sh
source "$root/components/lefthook/lib/standards-remote.sh"

command -v lefthook >/dev/null 2>&1 || skip_suite 'lefthook not installed'

work="$(mktemp -d)" || exit 2
trap 'rm -rf "$work"' EXIT

commit_settings() {
  local dir="$1" settings="$2" file="${3:-automation.json}"
  mkdir -p "$(dirname "$dir/$file")"
  printf '%s\n' "$settings" >"$dir/$file"
  git -C "$dir" add "$file"
  git -C "$dir" -c core.hooksPath= commit -q -m settings "$file"
}

run_hook_job() {
  (cd "$1" && lefthook run pre-commit --job "$2" 2>&1)
}

remote_repo="$work/remote"
make_standards_remote "$remote_repo"

no_biome_repo="$work/no-biome"
make_repo "$no_biome_repo"
cat >"$no_biome_repo/lefthook.yml" <<YAML
min_version: "2.0.5"
remotes:
  - git_url: $remote_repo
    configs:
      - components/lefthook/pipeline.yaml
YAML
printf '{\n  "version": 1\n}\n' >"$no_biome_repo/sample.json"
git -C "$no_biome_repo" add sample.json
(cd "$no_biome_repo" && lefthook install >/dev/null 2>&1)
for job in standards-format-js standards-lint-js; do
  hook_out="$(run_hook_job "$no_biome_repo" "$job")"
  assert_exit "$job skips cleanly when repo has no biome.json" 0 "$?"
  assert_contains "$job says that it skipped" "$hook_out" "$job: skipped"
done
assert_eq 'standards-format-js preserves 2-space JSON in non-Biome repo' '  "version": 1' "$(sed -n '2p' "$no_biome_repo/sample.json")"

enforcing_repo="$work/enforcing-js"
linked_worktree="$enforcing_repo/.claude/worktrees/linked"
make_repo "$enforcing_repo"
cp "$no_biome_repo/lefthook.yml" "$enforcing_repo/"
cat >"$enforcing_repo/automation.json" <<'JSON'
{
  "checks": {
    "languages": ["javascript"],
    "staticAnalysis": { "mode": "enforcing" }
  }
}
JSON
cat >"$enforcing_repo/legacy.js" <<'JS'
export function log(a, b, c, d, e) {
  // biome-ignore lint/suspicious/noConsole: fixture proves the org rule is active
  console.log(a, b, c, d, e);
}
JS
printf 'export const legacy%s = (a, b, c, d, e, f) => a + b + c + d + e + f;\n' {1..25} >"$enforcing_repo/many.js"
printf 'console.log("old");\n' >"$enforcing_repo/old-error.js"
git -C "$enforcing_repo" add lefthook.yml automation.json legacy.js many.js old-error.js
git -C "$enforcing_repo" commit -q -m "legacy code"
git -C "$enforcing_repo" worktree add -q -b linked "$linked_worktree"
(cd "$enforcing_repo" && lefthook install >/dev/null 2>&1)
assert_exit 'lefthook install fetches the Biome slices cleanly' 0 "$?"

two_space_json='{
  "version": 1
}'

check_enforced_biome_hooks() {
  local label="$1" dir="$2" hook_out
  printf '%s\n' "$two_space_json" >"$dir/two-space.json"
  printf 'export const ready = true;\n' >>"$dir/legacy.js"
  git -C "$dir" add two-space.json legacy.js
  hook_out="$(run_hook_job "$dir" standards-lint-js)"
  assert_exit "$label: standards-lint-js passes clean files" 0 "$?"
  assert_not_contains "$label: standards-lint-js applies the org rules" "$hook_out" 'suppressions/unused'

  printf '{\n\t"version": 1\n}\n' >"$dir/tabs.json"
  printf "export const quoted = 'single'\n" >"$dir/quotes.js"
  git -C "$dir" add tabs.json quotes.js
  run_hook_job "$dir" standards-format-js >/dev/null
  assert_exit "$label: standards-format-js succeeds without a repository Biome config" 0 "$?"
  assert_eq "$label: standards-format-js keeps 2-space JSON" "$two_space_json" "$(cat "$dir/two-space.json")"
  assert_eq "$label: standards-format-js turns tabs into 2 spaces" "$two_space_json" "$(cat "$dir/tabs.json")"
  assert_eq "$label: standards-format-js applies the org quote style" 'export const quoted = "single";' "$(cat "$dir/quotes.js")"

  printf 'console.log("debug");\n' >"$dir/bad.js"
  git -C "$dir" add bad.js
  hook_out="$(run_hook_job "$dir" standards-lint-js)"
  assert_exit "$label: standards-lint-js fails on an org rule violation" 1 "$?"
  assert_contains "$label: standards-lint-js names the org rule" "$hook_out" 'lint/suspicious/noConsole'
  git -C "$dir" rm -qf bad.js

  printf 'export const total = (a, b, c, d, e, f) => a + b + c + d + e + f;\n' >>"$dir/legacy.js"
  git -C "$dir" add legacy.js
  hook_out="$(run_hook_job "$dir" standards-lint-js)"
  assert_exit "$label: standards-lint-js fails when a file gains a complexity finding" 1 "$?"
  assert_contains "$label: the complexity failure names the rule" "$hook_out" 'lint/complexity/useMaxParams'
  assert_not_contains "$label: the complexity failure reports no unrelated findings" "$hook_out" 'suppressions/unused'
}

check_enforced_biome_hooks 'main clone' "$enforcing_repo"
check_enforced_biome_hooks 'linked worktree' "$linked_worktree"

check_own_complexity_file() {
  printf '{}\n' >"$enforcing_repo/biome-complexity.json"
  printf 'export const total = (a, b, c, d, e, f) => a + b + c + d + e + f;\n' >"$enforcing_repo/total.js"
  git -C "$enforcing_repo" add total.js
  run_hook_job "$enforcing_repo" standards-lint-js >/dev/null
  assert_exit 'standards-lint-js ignores a biome-complexity.json in the repository root' 1 "$?"
  rm "$enforcing_repo/biome-complexity.json"
  git -C "$enforcing_repo" rm -qf total.js
}
check_own_complexity_file

check_old_file_with_many_findings() {
  local hook_out
  git -C "$enforcing_repo" reset -q --hard
  git -C "$enforcing_repo" mv many.js moved.js
  hook_out="$(run_hook_job "$enforcing_repo" standards-lint-js)"
  assert_exit 'standards-lint-js refuses the old complexity findings of a renamed file' 1 "$?"
  assert_contains 'the complexity failure shows every finding' "$hook_out" 'moved.js:25:'
  git -C "$enforcing_repo" reset -q --hard
}
check_old_file_with_many_findings

check_type_that_biome_reads() {
  local file="$1" valid="$2" broken="$3" job hook_out
  printf '%s\n' "$valid" >"$enforcing_repo/$file"
  git -C "$enforcing_repo" add "$file"
  for job in standards-format-js standards-lint-js; do
    hook_out="$(run_hook_job "$enforcing_repo" "$job")"
    assert_exit "$job passes the valid $file" 0 "$?"
    assert_not_contains "$job reads the valid $file" "$hook_out" 'no files for inspection'
  done
  assert_eq "standards-format-js leaves the formatted $file alone" "$valid" "$(cat "$enforcing_repo/$file")"
  printf '%s\n' "$broken" >"$enforcing_repo/$file"
  git -C "$enforcing_repo" add "$file"
  for job in standards-format-js standards-lint-js; do
    hook_out="$(run_hook_job "$enforcing_repo" "$job")"
    assert_exit "$job refuses the broken $file" 1 "$?"
    assert_contains "$job names the broken $file" "$hook_out" "$file"
  done
  git -C "$enforcing_repo" rm -qf "$file"
}
check_type_that_biome_reads icon.svg \
  $'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1 1">\n  <title>Dot</title>\n  <path d="M0 0h1v1z" />\n</svg>' \
  '<svg xmlns="http://www.w3.org/2000/svg"><title>Dot</title><path d="M0 0"</svg>'
check_type_that_biome_reads demo.code-workspace \
  $'{\n  // The root folder.\n  "folders": [{ "path": "." }]\n}' \
  '{ "folders": ['

check_biome_gate() {
  local label="$1" checks="$2" expected="$3" job hook_out hook_rc
  local settings_file="${4:-automation.json}" unformatted='console.log( "debug" )'
  git -C "$enforcing_repo" rm -qf automation.json
  git -C "$enforcing_repo" -c core.hooksPath= commit -q -m 'no settings'
  commit_settings "$enforcing_repo" "{ \"checks\": $checks }" "$settings_file"
  printf '%s\n' "$unformatted" >"$enforcing_repo/gate.js"
  git -C "$enforcing_repo" add gate.js
  for job in standards-lint-js standards-format-js; do
    hook_out="$(run_hook_job "$enforcing_repo" "$job")"
    hook_rc=$?
    if [[ "$expected" == skips ]]; then
      assert_exit "$job skips when $label" 0 "$hook_rc"
      assert_contains "$job says that it skips when $label" "$hook_out" "$job: skipped"
    else
      assert_not_contains "$job runs when $label" "$hook_out" "$job: skipped"
    fi
  done
  if [[ "$expected" == skips ]]; then
    assert_eq "standards-format-js leaves files alone when $label" "$unformatted" "$(cat "$enforcing_repo/gate.js")"
  else
    assert_eq "standards-format-js formats when $label" 'console.log("debug");' "$(cat "$enforcing_repo/gate.js")"
  fi
  git -C "$enforcing_repo" reset -q --hard "$legacy_commit"
}
legacy_commit="$(git -C "$enforcing_repo" rev-parse HEAD)"

check_biome_gate 'the languages leave out javascript' \
  '{ "languages": ["shell"], "staticAnalysis": { "mode": "enforcing" } }' runs
check_biome_gate 'static analysis is advisory' \
  '{ "languages": ["javascript"], "staticAnalysis": { "mode": "advisory" } }' skips
check_biome_gate 'static analysis has no mode' '{ "languages": ["javascript"] }' runs
check_biome_gate 'the shared Biome check is off' \
  '{ "staticAnalysis": { "mode": "enforcing" }, "runChecks": { "biome": false } }' skips
check_biome_gate 'the shared Biome check is off and says why' \
  '{ "runChecks": { "biome": { "enabled": false, "reason": "fixture" } } }' skips
check_biome_gate 'the shared Biome check is on over the switch of the tool' \
  '{ "runChecks": { "biome": true }, "staticAnalysis": { "tools": { "biome": { "enabled": false } } } }' runs
check_biome_gate '.github/automation.json leaves Biome on' '{}' runs .github/automation.json
check_biome_gate '.github/automation.json turns Biome off' \
  '{ "staticAnalysis": { "tools": { "biome": { "enabled": false } } } }' skips .github/automation.json
check_biome_gate 'Biome is turned off' \
  '{ "languages": ["javascript"], "staticAnalysis": { "mode": "enforcing", "tools": { "biome": { "enabled": false } } } }' skips
check_biome_gate 'Biome is advisory' \
  '{ "languages": ["javascript"], "staticAnalysis": { "mode": "enforcing", "tools": { "biome": { "mode": "advisory" } } } }' skips
check_biome_gate 'Biome alone is enforcing' \
  '{ "languages": ["javascript"], "staticAnalysis": { "mode": "advisory", "tools": { "biome": { "mode": "enforcing" } } } }' runs
check_biome_gate 'the shared Biome mode is advisory over the mode of the tool' \
  '{ "runChecks": { "biomeMode": "advisory" }, "staticAnalysis": { "tools": { "biome": { "mode": "enforcing" } } } }' skips
check_biome_gate 'Biome is in auto mode' \
  '{ "languages": ["javascript"], "staticAnalysis": { "mode": "enforcing", "tools": { "biome": { "mode": "auto" } } } }' runs

check_biome_gate 'a section is null' '{ "runChecks": null, "staticAnalysis": null }' runs

check_uncommitted_settings() {
  local label="$1" settings="$2" job
  git -C "$enforcing_repo" reset -q --hard "$legacy_commit"
  printf 'console.log("debug");\n' >"$enforcing_repo/bad.js"
  git -C "$enforcing_repo" add bad.js
  printf '%s\n' "$settings" >"$enforcing_repo/automation.json"
  run_hook_job "$enforcing_repo" standards-lint-js >/dev/null
  assert_exit "settings that $label are not used before they are staged" 1 "$?"
  git -C "$enforcing_repo" add automation.json
  run_hook_job "$enforcing_repo" standards-lint-js >/dev/null
  assert_exit "settings that $label do not hold for the commit that brings them" 1 "$?"
  git -C "$enforcing_repo" rm -qf automation.json
  run_hook_job "$enforcing_repo" standards-lint-js >/dev/null
  assert_exit "removing the file does not help in the same commit as settings that $label" 1 "$?"
  commit_settings "$enforcing_repo" "$settings"
  for job in standards-lint-js standards-format-js; do
    run_hook_job "$enforcing_repo" "$job" >/dev/null
    assert_exit "$job follows settings that $label once they are committed" 0 "$?"
  done
  git -C "$enforcing_repo" reset -q --hard "$legacy_commit"
}
check_uncommitted_settings 'turn Biome off' '{ "checks": { "runChecks": { "biome": { "enabled": false } } } }'
check_uncommitted_settings 'make Biome advisory' '{ "checks": { "staticAnalysis": { "mode": "advisory" } } }'

check_shared_default_mode() {
  local hook_out
  commit_settings "$enforcing_repo" '{ "checks": {} }'
  printf 'export const touched = true;\n' >>"$enforcing_repo/old-error.js"
  git -C "$enforcing_repo" add old-error.js
  hook_out="$(run_hook_job "$enforcing_repo" standards-lint-js)"
  assert_exit 'without a Biome mode, standards-lint-js lets an old error in a touched file through' 0 "$?"
  assert_contains 'without a Biome mode, standards-lint-js counts the old error' "$hook_out" 'left out 1 finding(s)'

  printf 'console.log("new");\n' >>"$enforcing_repo/old-error.js"
  git -C "$enforcing_repo" add old-error.js
  hook_out="$(run_hook_job "$enforcing_repo" standards-lint-js)"
  assert_exit 'without a Biome mode, standards-lint-js refuses a new error' 1 "$?"
  assert_contains 'without a Biome mode, standards-lint-js names the new error' "$hook_out" 'old-error.js:3: [lint/suspicious/noConsole]'

  git -C "$enforcing_repo" reset -q --hard "$legacy_commit"
  printf 'export const touched = true;\n' >>"$enforcing_repo/old-error.js"
  git -C "$enforcing_repo" add old-error.js
  run_hook_job "$enforcing_repo" standards-lint-js >/dev/null
  assert_exit 'the mode of the repository wins over the shared Biome default' 1 "$?"
}
check_shared_default_mode

check_excluded_files() {
  local mode="$1" exclude hook_out copy='console.log( "copy" )'
  exclude='{ "checks": { "staticAnalysis": { "mode": "'$mode'", "tools": { "biome": { "exclude": [
    { "glob": "copies/**", "reason": "a copy" }] } } } } }'
  git -C "$enforcing_repo" reset -q --hard "$legacy_commit"
  mkdir -p "$enforcing_repo/copies"
  printf '%s\n' "$copy" >"$enforcing_repo/copies/copy.js"
  printf '%s\n' "$exclude" >"$enforcing_repo/automation.json"
  git -C "$enforcing_repo" add copies/copy.js automation.json
  run_hook_job "$enforcing_repo" standards-lint-js >/dev/null
  assert_exit "$mode: an exclusion in automation.json does not count in the commit that adds it" 1 "$?"

  git -C "$enforcing_repo" reset -q copies/copy.js
  commit_settings "$enforcing_repo" "$exclude"
  git -C "$enforcing_repo" add copies/copy.js
  run_hook_job "$enforcing_repo" standards-lint-js >/dev/null
  assert_exit "$mode: standards-lint-js leaves out a file that automation.json excludes" 0 "$?"
  run_hook_job "$enforcing_repo" standards-format-js >/dev/null
  assert_eq "$mode: standards-format-js does not change that file" "$copy" "$(cat "$enforcing_repo/copies/copy.js")"

  printf '%s\n' "$copy" >"$enforcing_repo/own.js"
  git -C "$enforcing_repo" add own.js
  hook_out="$(run_hook_job "$enforcing_repo" standards-lint-js)"
  assert_exit "$mode: standards-lint-js still checks the other files" 1 "$?"
  assert_contains "$mode: the other file is named" "$hook_out" 'own.js:1'
  assert_not_contains "$mode: the excluded file is not named" "$hook_out" 'copies/copy.js'
  git -C "$enforcing_repo" reset -q --hard "$legacy_commit"
}
check_excluded_files enforcing
check_excluded_files auto

check_unusable_shared_default() {
  local label="$1" content="$2" hook_out standards_clone defaults_file stated_fix
  git -C "$enforcing_repo" reset -q --hard "$legacy_commit"
  commit_settings "$enforcing_repo" '{ "checks": {} }'
  printf 'export const ready = true;\n' >"$enforcing_repo/ready.js"
  git -C "$enforcing_repo" add ready.js
  standards_clone="$(find "$enforcing_repo/.git/info/lefthook-remotes" -mindepth 1 -maxdepth 1)"
  defaults_file="$standards_clone/components/check-defaults/check-defaults.json"
  printf '%s' "$content" >"$defaults_file"
  [[ -n "$content" ]] || rm "$defaults_file"

  hook_out="$(run_hook_job "$enforcing_repo" standards-lint-js)"
  assert_exit "standards-lint-js fails when check-defaults.json is $label" 1 "$?"
  assert_contains "standards-lint-js names check-defaults.json when it is $label" "$hook_out" 'components/check-defaults/check-defaults.json is missing, invalid JSON'
  assert_not_contains "standards-lint-js does not blame automation.json when check-defaults.json is $label" "$hook_out" 'automation.json is not valid JSON'

  stated_fix="$(sed -n 's/.* Fix: \(git -C .*check-defaults\.json\)\. If .*/\1/p' <<<"$hook_out")"
  (cd "$enforcing_repo" && sh -c "${stated_fix:-false}")
  run_hook_job "$enforcing_repo" standards-lint-js >/dev/null
  assert_exit "standards-lint-js passes after the stated fix for a check-defaults.json that is $label" 0 "$?"
}
check_unusable_shared_default missing ''
check_unusable_shared_default truncated '{ "staticAnalysis": '
check_unusable_shared_default 'without a mode' '{}'

printf '{ "checks": \n' >"$enforcing_repo/automation.json"
git -C "$enforcing_repo" add automation.json
hook_out="$(run_hook_job "$enforcing_repo" standards-lint-js)"
assert_exit 'standards-lint-js fails when automation.json cannot be read' 1 "$?"
assert_contains 'standards-lint-js says how to fix an unreadable automation.json' "$hook_out" 'standards-lint-js: automation.json is not valid JSON'

layered_repo="$work/layered"
layered_worktree="$layered_repo/.claude/worktrees/linked"
make_repo "$layered_repo"
cp "$enforcing_repo/lefthook.yml" "$layered_repo/"
printf 'export async function load() {\n  return 1;\n}\n' >"$layered_repo/loader.ts"
git -C "$layered_repo" add lefthook.yml loader.ts
git -C "$layered_repo" commit -q -m seed
git -C "$layered_repo" worktree add -q -b linked "$layered_worktree"
printf '.claude/\n' >>"$layered_repo/.git/info/exclude"
(cd "$layered_repo" && lefthook install >/dev/null 2>&1)
assert_exit 'lefthook install fetches the slices for the layered repository' 0 "$?"

run_biome_job() {
  git -C "$1" add -A
  run_hook_job "$1" "$2"
}

check_layered_biome_config() {
  local label="$1" dir="$2" hook_out git_dir
  local enforcing='{ "checks": { "staticAnalysis": { "mode": "enforcing" } } }'
  local console_call='console.log("debug");'
  printf '{ "root": true }\n' >"$layered_worktree/biome.json"
  printf '%s\n' "$enforcing" >"$dir/automation.json"

  printf '{ "files": { "includes": ["**", "!generated.js"] } }\n' >"$dir/biome.json"
  printf '%s\n' "$console_call" >"$dir/generated.js"
  hook_out="$(run_biome_job "$dir" standards-lint-js)"
  assert_exit "$label: a repository Biome file keeps its own excludes" 0 "$?"
  printf '%s\n' "$console_call" >"$dir/app.js"
  hook_out="$(run_biome_job "$dir" standards-lint-js)"
  assert_exit "$label: the org rules apply under a repository Biome file" 1 "$?"
  assert_contains "$label: the org rule is named" "$hook_out" 'app.js:1:1 lint/suspicious/noConsole'
  assert_not_contains "$label: the excluded file is not reported" "$hook_out" 'generated.js'

  printf '{ "linter": { "rules": { "suspicious": { "noConsole": "off" } } } }\n' >"$dir/biome.json"
  hook_out="$(run_biome_job "$dir" standards-lint-js)"
  assert_exit "$label: the repository file overrides an org rule" 0 "$?"
  printf 'import { load } from "./loader.ts";\n\nload();\n' >"$dir/floating.ts"
  hook_out="$(run_biome_job "$dir" standards-lint-js)"
  assert_exit "$label: the pre-commit hook leaves a rule that follows imports to the pre-push hook" 0 "$?"
  hook_out="$(cd "$dir" && sh "$root/components/biome/biome.sh" lint floating.ts 2>&1)"
  assert_exit "$label: biome.sh applies a rule that follows imports" 1 "$?"
  assert_contains "$label: the rule that follows imports is named" "$hook_out" 'lint/nursery/noFloatingPromises'
  git -C "$dir" rm -qf floating.ts

  printf 'a {\n  colr: red;\n}\n' >"$dir/page.css"
  hook_out="$(run_biome_job "$dir" standards-lint-js)"
  assert_exit "$label: a css finding blocks" 1 "$?"
  assert_contains "$label: the css rule is named" "$hook_out" 'lint/correctness/noUnknownProperty'

  printf "<main><img src='a.png'></main>\n" | tee "$dir/page.htm" >"$dir/page.html"
  hook_out="$(run_biome_job "$dir" standards-lint-js)"
  assert_exit "$label: an HTML finding blocks" 1 "$?"
  assert_contains "$label: the .html page is named" "$hook_out" 'page.html:1:7 lint/a11y/useAltText'
  assert_contains "$label: the .htm page is named" "$hook_out" 'page.htm:1:7 lint/a11y/useAltText'
  hook_out="$(run_biome_job "$dir" standards-format-js)"
  assert_exit "$label: standards-format-js leaves css and HTML lint errors to standards-lint-js" 0 "$?"
  assert_eq "$label: standards-format-js formats HTML" '<main><img src="a.png"></main>' "$(cat "$dir/page.html")"
  git -C "$dir" rm -qf page.css page.html page.htm

  printf "on:   push\nenv:\n  A: 'one'\n" >"$dir/flow.yml"
  run_biome_job "$dir" standards-format-js >/dev/null
  assert_exit "$label: standards-format-js accepts valid YAML" 0 "$?"
  assert_eq "$label: standards-format-js formats YAML" $'on: push\nenv:\n  A: "one"' "$(cat "$dir/flow.yml")"
  printf 'env: [one\n' >"$dir/flow.yml"
  hook_out="$(run_biome_job "$dir" standards-format-js)"
  assert_exit "$label: standards-format-js refuses broken YAML" 1 "$?"
  assert_contains "$label: the broken YAML file is named" "$hook_out" 'flow.yml:'
  git -C "$dir" rm -qf flow.yml

  mkdir -p "$dir/tools/vendor/lib"
  printf "on:   push\nenv:\n  A: 'one'\n" >"$dir/tools/vendor/lib/flow.yml"
  printf '%s\n' 'export function f(){eval("1")}' >"$dir/tools/vendor/lib/code.js"
  run_biome_job "$dir" standards-format-js >/dev/null
  assert_exit "$label: standards-format-js accepts a change in vendor/" 0 "$?"
  assert_eq "$label: standards-format-js leaves YAML in vendor/ as it is" $'on:   push\nenv:\n  A: \'one\'' "$(cat "$dir/tools/vendor/lib/flow.yml")"
  run_biome_job "$dir" standards-lint-js >/dev/null
  assert_exit "$label: standards-lint-js leaves out vendor/" 0 "$?"
  git -C "$dir" rm -qrf tools/vendor

  printf "import { z } from 'z';\nimport { a } from 'a';\n\nconsole.log(a, z);\n" >"$dir/imports.js"
  run_biome_job "$dir" standards-format-js >/dev/null
  assert_exit "$label: standards-format-js succeeds with a repository Biome file" 0 "$?"
  assert_eq "$label: standards-format-js sorts imports and uses the org quote style" \
    $'import { a } from "a";\nimport { z } from "z";\n\nconsole.log(a, z);' "$(cat "$dir/imports.js")"

  git_dir="$(git -C "$dir" rev-parse --absolute-git-dir)"
  assert_eq "$label: no layered config is left behind" '' "$(find "$git_dir" -maxdepth 1 -name 'biome-hook.*')"
}
check_layered_biome_config 'main clone' "$layered_repo"

check_rules_of_each_step() {
  local dir="$work/rules-of-each-step" job
  make_repo "$dir"
  cp "$no_biome_repo/lefthook.yml" "$layered_repo/automation.json" "$dir/"
  mkdir -p "$dir/node_modules/.bin"
  printf 'node_modules/\n' >"$dir/.gitignore"
  printf 'export const answer = 42;\n' >"$dir/app.js"
  cat >"$dir/node_modules/.bin/biome" <<'SH'
#!/bin/sh
for word in "$@"; do
  case "$word" in --config-path=*) cp "${word#*=}" "$RECEIVED_CONFIG" ;; esac
done
SH
  chmod +x "$dir/node_modules/.bin/biome"
  (cd "$dir" && lefthook install >/dev/null 2>&1)
  for job in standards-format-js standards-lint-js; do
    RECEIVED_CONFIG="$work/received.json" run_biome_job "$dir" "$job" >/dev/null
    node -p 'const { linter } = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
      const groups = Object.values(linter?.rules ?? {});
      groups.length > 0 && groups.every((level) => level === "off") ? "off" : "kept"' "$work/received.json"
  done
}
assert_eq 'standards-format-js turns every lint rule off and standards-lint-js keeps them' $'off\nkept' "$(check_rules_of_each_step)"
check_layered_biome_config 'linked worktree' "$layered_worktree"

check_declared_includes() {
  local label="$1" config="$2" reported="$3" ignored="$4" hook_out
  git -C "$layered_repo" reset -q --hard
  printf '{ "checks": {} }\n' >"$layered_repo/automation.json"
  mkdir -p "$layered_repo/src" "$layered_repo/other"
  printf 'console.log("debug");\n' | tee "$layered_repo/src/a.js" >"$layered_repo/other/b.js"
  printf '{ "files": { "includes": ["**", "!other/**"] } }\n' >"$layered_repo/shared.json"
  printf '%s\n' "$config" >"$layered_repo/biome.jsonc"
  hook_out="$(run_biome_job "$layered_repo" standards-lint-js)"
  assert_exit "$label: standards-lint-js reports the finding" 1 "$?"
  assert_contains "$label: $reported is checked" "$hook_out" "$reported:1: [lint/suspicious/noConsole]"
  [[ -z "$ignored" ]] || assert_not_contains "$label: $ignored is left out" "$hook_out" "$ignored"
}
check_declared_includes 'an includes list in a comment' \
  $'{\n  // "files": { "includes": ["src/**"] },\n  "root": true\n}' other/b.js ''
check_declared_includes 'an includes list after a brace in a comment' \
  '{ "files": { "maxSize": 100000 /* {x} */, "includes": ["**", "!other/**"] } }' src/a.js other/b.js
check_declared_includes 'an includes list from an extended file' \
  '{ "extends": ["./shared.json"] }' src/a.js other/b.js

check_unenforced_biome_file() {
  local hook_out
  git -C "$layered_repo" reset -q --hard
  printf '{}\n' >"$layered_repo/biome.json"
  printf 'console.log("debug");\n' >"$layered_repo/app.js"

  commit_settings "$layered_repo" '{ "checks": { "runChecks": { "biome": false } } }'
  hook_out="$(run_biome_job "$layered_repo" standards-lint-js)"
  assert_exit 'standards-lint-js leaves the org rules out when the shared Biome check is off' 0 "$?"
  printf 'debugger;\n' >>"$layered_repo/app.js"
  hook_out="$(run_biome_job "$layered_repo" standards-lint-js)"
  assert_exit 'standards-lint-js still applies the repository Biome file when the shared Biome check is off' 1 "$?"
  assert_contains 'standards-lint-js names the rule of the repository Biome file' "$hook_out" 'lint/suspicious/noDebugger'
  mkdir -p "$layered_repo/node_modules/.bin"
  printf '#!/bin/sh\ncase "$*" in *--html-*) exit 1 ;; esac\n' >"$layered_repo/node_modules/.bin/biome"
  chmod +x "$layered_repo/node_modules/.bin/biome"
  run_biome_job "$layered_repo" standards-format-js >/dev/null
  assert_exit 'standards-format-js passes no HTML option to the own Biome of a repository without the shared check' 0 "$?"
  rm -r "$layered_repo/node_modules"

  commit_settings "$layered_repo" '{ "checks": { "staticAnalysis": { "tools": { "biome": { "mode": "advisory" } } } } }'
  for job in standards-lint-js standards-format-js; do
    hook_out="$(run_biome_job "$layered_repo" "$job")"
    assert_exit "$job does not block an advisory repository that has a Biome file" 0 "$?"
    assert_contains "$job says that it skips an advisory repository" "$hook_out" "$job: skipped"
  done
}
check_unenforced_biome_file

check_disabled_formatter() {
  local unformatted='const x=1;'
  git -C "$layered_repo" reset -q --hard
  printf '{ "checks": {} }\n' >"$layered_repo/automation.json"
  printf '{\n  // comment\n  "formatter": { "enabled": false, },\n}\n' >"$layered_repo/biome.jsonc"
  printf '%s\n' "$unformatted" >"$layered_repo/spacing.js"
  run_biome_job "$layered_repo" standards-format-js >/dev/null
  assert_exit 'standards-format-js exits 0 when biome.jsonc turns the formatter off' 0 "$?"
  assert_eq 'standards-format-js leaves the file alone when biome.jsonc turns the formatter off' \
    "$unformatted" "$(cat "$layered_repo/spacing.js")"
}
check_disabled_formatter

check_neighboring_worktrees() {
  local bare_worktree="$layered_repo/.claude/worktrees/bare" hook_out
  git -C "$layered_repo" reset -q --hard
  git -C "$layered_repo" worktree add -q -b bare "$bare_worktree"
  printf '{ "root": true }\n' | tee "$layered_repo/biome.json" >"$layered_worktree/biome.json"
  printf '{ "checks": {} }\n' >"$bare_worktree/automation.json"
  printf 'const answer = 42;\n\nconsole.log(answer);\n' >"$bare_worktree/app.js"
  hook_out="$(run_biome_job "$bare_worktree" standards-lint-js)"
  assert_exit 'standards-lint-js checks a worktree whose neighbors have a Biome file' 1 "$?"
  assert_contains 'standards-lint-js reports the finding of that worktree' "$hook_out" 'app.js:3: [lint/suspicious/noConsole]'
  printf 'export const answer=42;\n' >"$bare_worktree/app.js"
  run_biome_job "$bare_worktree" standards-lint-js >/dev/null
  assert_exit 'standards-lint-js passes a clean worktree whose neighbors have a Biome file' 0 "$?"
  run_biome_job "$bare_worktree" standards-format-js >/dev/null
  assert_exit 'standards-format-js succeeds in that worktree' 0 "$?"
  assert_eq 'standards-format-js formats the file of that worktree' 'export const answer = 42;' "$(cat "$bare_worktree/app.js")"
  rm "$layered_repo/biome.json"
}
check_neighboring_worktrees

check_biome_config_error() {
  local installed="$1" pinned="$2" advice="$3" job hook_out
  git -C "$layered_repo" reset -q --hard
  mkdir -p "$layered_repo/node_modules/.bin"
  cat >"$layered_repo/node_modules/.bin/biome" <<SH
#!/bin/sh
if [ "\$1" = --version ]; then
  echo 'Version: $installed'
  exit 0
fi
echo '  × Biome exited because the configuration resulted in errors. Please fix them.' >&2
exit 1
SH
  chmod +x "$layered_repo/node_modules/.bin/biome"
  printf 'node_modules/\n' >"$layered_repo/.gitignore"
  printf '{ "checks": {} }\n' >"$layered_repo/automation.json"
  [[ -z "$pinned" ]] ||
    printf '{ "devDependencies": { "@biomejs/biome": "%s" } }\n' "$pinned" >"$layered_repo/package.json"
  for job in standards-lint-js standards-format-js; do
    hook_out="$(run_biome_job "$layered_repo" "$job")"
    assert_exit "$job fails when Biome $installed rejects its configuration" 1 "$?"
    assert_contains "$job names the installed Biome $installed" "$hook_out" "Biome $installed"
    assert_contains "$job says how to fix it when package.json pins '$pinned'" "$hook_out" "$advice"
    assert_contains "$job says what is not a fix when package.json pins '$pinned'" "$hook_out" 'Not a fix:'
  done
  rm -r "$layered_repo/node_modules"
}
organization_biome="$(jq -r '.devDependencies["@biomejs/biome"]' "$root/package.json")"
check_biome_config_error 2.5.13 "$organization_biome" "package.json pins $organization_biome. Run: npm ci"
check_biome_config_error 2.5.13 '' "Fix: install Biome $organization_biome"
check_biome_config_error 2.5.13 2.5.13 "Fix: pin @biomejs/biome $organization_biome in package.json"
check_biome_config_error "$organization_biome" "$organization_biome" 'Fix: correct the configuration file'
[[ $FAILED -eq 0 ]] || exit 1
