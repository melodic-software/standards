#!/usr/bin/env bash
set -uo pipefail
root="$(git rev-parse --show-toplevel)"
# shellcheck source=harness/shell/lib.sh
source "$root/harness/shell/lib.sh"

command -v lefthook >/dev/null 2>&1 || skip_suite 'lefthook not installed'

work="$(mktemp -d)" || exit 2
trap 'rm -rf "$work"' EXIT
export GIT_CONFIG_GLOBAL="$work/gitconfig" GIT_CONFIG_NOSYSTEM=1

for slice in security format format-grouped lint lint-grouped pipeline comment-lint guardrails guardrails-hooks default lua native-extras; do
  file="$root/components/lefthook/$slice.yaml"
  assert_file_exists "components/lefthook/$slice.yaml exists" "$file"
  assert_eq "components/lefthook/$slice.yaml declares no skip" \
    '0' "$(grep -c '^ *skip:' "$file" || true)"
  assert_eq "components/lefthook/$slice.yaml declares no top-level min_version/glob_matcher/assert_lefthook_installed" \
    '0' "$(grep -cE '^(min_version|glob_matcher|assert_lefthook_installed|output|colors):' "$file" || true)"

  repo="$work/validate-$slice"
  make_repo "$repo"
  cp "$root"/components/lefthook/*.yaml "$repo/"
  printf 'extends:\n  - %s.yaml\n' "$slice" >"$repo/lefthook.yml"
  (cd "$repo" && lefthook validate >/dev/null 2>&1)
  assert_exit "lefthook validate accepts components/lefthook/$slice.yaml" 0 "$?"
done

assert_contains 'standards-gitleaks.sh passes --redact' \
  "$(cat "$root/.lefthook/pre-commit/standards-gitleaks.sh")" '--redact'

while IFS= read -r script; do
  target="$root/.lefthook/pre-commit/$script"
  assert_file_exists ".lefthook/pre-commit/$script exists" "$target"
  if [[ -x "$target" ]]; then
    pass ".lefthook/pre-commit/$script is executable"
  else
    fail ".lefthook/pre-commit/$script is not executable"
  fi
done < <(grep -hE '^\s*script:\s*' "$root"/components/lefthook/{security,format,format-grouped,lint,lint-grouped,comment-lint,lua,native-extras}.yaml | awk '{print $2}' | sort -u)

for pair in \
  "commit-msg/standards-commit-msg-convention.sh" \
  "pre-commit/standards-pre-commit-content.sh" \
  "pre-push/standards-pre-push-content.sh" \
  "pre-push/standards-pre-push-identity.sh"; do
  target="$root/.lefthook/$pair"
  assert_file_exists ".lefthook/$pair exists" "$target"
  if [[ -x "$target" ]]; then
    pass ".lefthook/$pair is executable"
  else
    fail ".lefthook/$pair is not executable"
  fi
done

for slice in lint lint-grouped security comment-lint guardrails guardrails-hooks native-extras; do
  assert_eq "$slice.yaml never sets stage_fixed" '0' \
    "$(grep -c 'stage_fixed:' "$root/components/lefthook/$slice.yaml" || true)"
done

for flat_slice in format lint; do
  assert_eq "$flat_slice.yaml stays flat (zero group: keys for backward compatibility)" '0' \
    "$(grep -c '^ *group:' "$root/components/lefthook/$flat_slice.yaml" || true)"
done
assert_contains 'format-grouped.yaml declares standards-format group' \
  "$(cat "$root/components/lefthook/format-grouped.yaml")" 'name: standards-format'
assert_contains 'lint-grouped.yaml declares standards-lint group' \
  "$(cat "$root/components/lefthook/lint-grouped.yaml")" 'name: standards-lint'

slice_jobs() {
  local slice="$1" group="${2:-}"
  (cd "$work/validate-$slice" && lefthook dump --format json) | jq -r --arg group "$group" '
    def tree: recurse(.group.jobs[]?);
    del(.extends)[].jobs[] | if $group == "" then . else tree | select(.name == $group) end
    | tree | select(.group | not)
    | "\(.name)\t\(tojson)"' | sort
}

slice_groups() {
  (cd "$work/validate-$1" && lefthook dump --format json) | jq -r '
    del(.extends)[].jobs[] | recurse(.group.jobs[]?) | select(.group) | del(.group.jobs) | "\(.name)\t\(tojson)"' | sort
}

differing_names() {
  comm -3 <(printf '%s\n' "$1") <(printf '%s\n' "$2") | tr -s '\t' '\n' | grep '^standards-' | sort -u
}

guardrails_pre_commit_jobs() {
  comm -23 <(slice_jobs guardrails) <(slice_jobs guardrails-hooks)
}

check_same_jobs_as_pipeline() {
  local slice="$1" group="$2" jobs
  jobs="$(slice_jobs "$slice")"
  if [[ "$group" == standards-lint ]]; then
    jobs="$({
      printf '%s\n' "$jobs"
      slice_jobs comment-lint
      guardrails_pre_commit_jobs
    } | sort)"
  fi
  assert_contains "$slice.yaml holds jobs" "$jobs" 'standards-'
  assert_eq "$slice.yaml and the group $group of pipeline.yaml define each job the same way. Fix: give the jobs named here one body in both files. Not a fix: dropping a job from one file" \
    '' "$(differing_names "$jobs" "$(slice_jobs pipeline "$group")")"
}
for slice in format format-grouped; do check_same_jobs_as_pipeline "$slice" standards-format; done
for slice in lint lint-grouped; do check_same_jobs_as_pipeline "$slice" standards-lint; done
grouped_settings="$(
  printf '%s\t%s\n' standards-pipeline '{"name":"standards-pipeline","group":{"piped":true}}'
  slice_groups format-grouped
  slice_groups lint-grouped
)"
for slice in pipeline default; do
  assert_eq "$slice.yaml keeps the group settings: standards-pipeline is only piped, and standards-format and standards-lint are set as in format-grouped.yaml and lint-grouped.yaml. Fix: in pipeline.yaml, remove the extra key from the group named here, or restore the missing one. Not a fix: an exclude or a glob on a group, which switches off every check in it" \
    '' "$(differing_names "$(sort <<<"$grouped_settings")" "$(slice_groups "$slice")")"
done
five_slices="$(for slice in security format lint comment-lint guardrails; do slice_jobs "$slice"; done | sort)"
assert_eq 'components/lefthook/default.yaml defines each job of the slices security, format, lint, comment-lint and guardrails once. Fix: put the job named here in pipeline.yaml or in a slice that default.yaml extends, and name a new slice in this test too. Not a fix: dropping a job or a slice' \
  '' "$(differing_names "$five_slices" "$(slice_jobs default)")"

check_selection_runs_each_job_once() {
  local label="$1" repo="$work/selection-$1" jobs
  shift
  make_repo "$repo"
  cp "$root"/components/lefthook/*.yaml "$repo/"
  { echo 'extends:' && printf '  - %s.yaml\n' "$@"; } >"$repo/lefthook.yml"
  jobs="$(cd "$repo" && lefthook dump --format json | jq -r '."pre-commit".jobs[] | recurse(.group.jobs[]?) | select(.group | not) | .name')"
  assert_eq "the $label selection runs no pre-commit job twice. Fix: keep the job named here in one of its slices ($*). Not a fix: exclude_tags in a repository" \
    '' "$(sort <<<"$jobs" | uniq -d)"
  assert_eq "the $label selection runs every pre-commit job of default.yaml. Fix: add the job named here to one of its slices ($*). Not a fix: dropping it from default.yaml" \
    '' "$(comm -13 <(sort -u <<<"$jobs") <(cd "$work/validate-default" && lefthook dump --format json | jq -r '."pre-commit".jobs[] | recurse(.group.jobs[]?) | select(.group | not) | .name' | sort -u))"
}
check_hadolint_files() {
  local repo="$work/dockerfiles" file ran
  make_repo "$repo"
  cp "$root"/components/lefthook/*.yaml "$repo/"
  printf 'glob_matcher: doublestar\nsource_dir: hooks\nextends:\n  - native-extras.yaml\n' >"$repo/lefthook.yml"
  mkdir -p "$repo/hooks/pre-commit" "$repo"/{app,old}
  printf '#!/bin/sh\nprintf "%%s\\n" "$@" >"%s/hadolint-files"\n' "$work" >"$repo/hooks/pre-commit/standards-hadolint.sh"
  chmod +x "$repo/hooks/pre-commit/standards-hadolint.sh"
  for file in Dockerfile app/Dockerfile app/Dockerfile.dev app/api.Dockerfile app/web.dockerfile old/dockerfile Dockerfile-notes.md app/install-Dockerfiles.sh; do
    printf 'FROM ubuntu:24.04\n' >"$repo/$file"
  done
  git -C "$repo" add -A
  (cd "$repo" && lefthook run pre-commit --job standards-hadolint >/dev/null 2>&1)
  ran="$(sort "$work/hadolint-files" | tr '\n' ' ')"
  assert_eq 'standards-hadolint checks the file names of the ci-workflows check, in any letter case' \
    'Dockerfile app/Dockerfile app/Dockerfile.dev app/api.Dockerfile app/web.dockerfile old/dockerfile ' "$ran"
}
check_hadolint_files

check_selection_runs_each_job_once flat security format lint comment-lint guardrails
check_selection_runs_each_job_once grouped security format-grouped lint-grouped comment-lint guardrails
check_selection_runs_each_job_once default default

for opt_in_job in standards-zizmor standards-hadolint standards-lint-jq; do
  assert_not_contains "default.yaml leaves opt-in $opt_in_job out of default pipeline" \
    "$(slice_jobs default)" "$opt_in_job"
  assert_contains "native-extras.yaml provides opt-in $opt_in_job in standards-lint" \
    "$(slice_jobs native-extras standards-lint)" "$opt_in_job"
done

remote_repo="$work/remote"
make_repo "$remote_repo"
mkdir -p "$remote_repo/components/lefthook" "$remote_repo/components/biome" "$remote_repo/components/path-detection" "$remote_repo/.github"
cp -R "$root/.lefthook" "$remote_repo/.lefthook"
cp -R "$root/components/max-file-lines" "$root/components/literal-ban-policy" "$remote_repo/components/"
cp -R "$root/components/lefthook/lib" "$root/components/lefthook/comment-lint" \
  "$root/components/lefthook/guardrails" \
  "$remote_repo/components/lefthook/"
cp "$root"/components/lefthook/*.yaml "$remote_repo/components/lefthook/"
cp "$root/components/path-detection/machine-path-patterns.sh" "$remote_repo/components/path-detection/"
cp "$root/.gitleaks.toml" "$root/.editorconfig-checker.json" "$root/_typos.toml" \
  "$root/.markdownlint-cli2.jsonc" "$root/.shellcheckrc" "$root/.yamllint.yaml" "$root/ruff.toml" "$root/biome.jsonc" \
  "$root/.hadolint.yaml" "$root/package.json" "$remote_repo/"
cp "$root/.github/actionlint.yaml" "$root/.github/zizmor.yaml" "$remote_repo/.github/"
cp "$root"/components/biome/{biome,biome-complexity}.json "$remote_repo/components/biome/"
git -C "$remote_repo" add -A
git -C "$remote_repo" commit -q -m "seed remote"

shims="$work/shims"
mkdir -p "$shims"
for tool in gitleaks editorconfig-checker typos; do
  cat >"$shims/$tool" <<SH
#!/usr/bin/env bash
printf '%s\n' "\$@" >"$work/$tool.log"
SH
  chmod +x "$shims/$tool"
done

consumer="$work/consumer"
make_repo "$consumer"
cat >"$consumer/lefthook.yml" <<YAML
min_version: "2.0.5"
remotes:
  - git_url: $remote_repo
    configs:
      - components/lefthook/security.yaml
      - components/lefthook/lint.yaml
pre-commit:
  exclude_tags:
    - typos
YAML
printf 'hello\n' >"$consumer/readme.txt"
git -C "$consumer" add readme.txt
(cd "$consumer" && lefthook install >/dev/null 2>&1)
assert_exit 'lefthook install fetches SRP remotes cleanly' 0 "$?"
(cd "$consumer" && PATH="$shims:$PATH" lefthook run pre-commit >/dev/null 2>&1)
assert_exit 'lefthook run pre-commit succeeds with exclude_tags' 0 "$?"
assert_file_exists 'security (gitleaks) still ran' "$work/gitleaks.log"
assert_contains 'gitleaks received --redact' "$(cat "$work/gitleaks.log")" '--redact'
assert_file_absent 'typos was skipped by exclude_tags' "$work/typos.log"

consumer_typos="$work/consumer-typos"
make_repo "$consumer_typos"
cat >"$consumer_typos/lefthook.yml" <<YAML
min_version: "2.0.5"
remotes:
  - git_url: $remote_repo
    configs:
      - components/lefthook/lint.yaml
YAML
sample_word="te""h"
printf '[default.extend-words]\n%s = "%s"\n' "$sample_word" "$sample_word" >"$consumer_typos/_typos.toml"
printf '%s word\n' "$sample_word" >"$consumer_typos/readme.txt"
git -C "$consumer_typos" add _typos.toml readme.txt
(cd "$consumer_typos" && lefthook install >/dev/null 2>&1)
(cd "$consumer_typos" && PATH="$shims:$PATH" lefthook run pre-commit --job standards-typos >/dev/null 2>&1)
assert_exit 'standards-typos succeeds with consumer _typos.toml' 0 "$?"
assert_eq 'standards-typos passes --config exactly once' '1' "$(grep -cx -- '--config' "$work/typos.log")"
assert_contains 'standards-typos passes --force-exclude' "$(cat "$work/typos.log")" '--force-exclude'
if command -v typos >/dev/null 2>&1; then
  (cd "$consumer_typos" && lefthook run pre-commit --job standards-typos >/dev/null 2>&1)
  assert_exit 'real typos merges consumer _typos.toml with standards --config' 0 "$?"
fi

ec_only_shims="$work/ec-only-shims"
mkdir -p "$ec_only_shims"
cat >"$ec_only_shims/ec" <<SH
#!/bin/sh
printf '%s\n' "\$@" >"$work/ec-alias.log"
SH
chmod +x "$ec_only_shims/ec"
ec_script="$(find "$consumer_typos/.git/info/lefthook-remotes" -name 'standards-editorconfig.sh' | head -n 1)"
(cd "$consumer_typos" && PATH="$ec_only_shims:/usr/bin:/bin" sh "$ec_script" readme.txt >/dev/null 2>&1)
assert_exit 'standards-editorconfig falls back to ec binary alias' 0 "$?"
assert_file_exists 'ec alias shim was invoked' "$work/ec-alias.log"

for srp_file in "$root"/components/lefthook/*.yaml; do
  assert_eq "${srp_file#"$root"/} declares no skip; the consumer owns that call" \
    '0' "$(grep -c '^ *skip:' "$srp_file" || true)"
done

no_biome_repo="$work/no-biome"
make_repo "$no_biome_repo"
cat >"$no_biome_repo/lefthook.yml" <<YAML
min_version: "2.0.5"
remotes:
  - git_url: $remote_repo
    configs:
      - components/lefthook/format.yaml
      - components/lefthook/lint.yaml
YAML
printf '{\n  "version": 1\n}\n' >"$no_biome_repo/sample.json"
git -C "$no_biome_repo" add sample.json
(cd "$no_biome_repo" && lefthook install >/dev/null 2>&1)
for job in standards-format-js standards-lint-js; do
  hook_out="$(cd "$no_biome_repo" && lefthook run pre-commit --job "$job" 2>&1)"
  assert_exit "$job skips cleanly when repo has no biome.json" 0 "$?"
  assert_contains "$job says that it skipped" "$hook_out" "$job: skipped"
done
assert_eq 'standards-format-js preserves 2-space JSON in non-Biome repo' '  "version": 1' "$(sed -n '2p' "$no_biome_repo/sample.json")"

enforcing_repo="$work/enforcing-js"
linked_worktree="$enforcing_repo/.claude/worktrees/linked"
make_repo "$enforcing_repo"
cat >"$enforcing_repo/lefthook.yml" <<YAML
min_version: "2.0.5"
remotes:
  - git_url: $remote_repo
    configs:
      - components/lefthook/format.yaml
      - components/lefthook/lint.yaml
YAML
cat >"$enforcing_repo/automation.json" <<'JSON'
{
  "checks": {
    "languages": ["javascript"],
    "staticAnalysis": { "mode": "enforcing" }
  }
}
JSON
cat >"$enforcing_repo/legacy.js" <<'JS'
export function log(a, b, c, d, e, f) {
  // biome-ignore lint/suspicious/noConsole: fixture proves the org rule is active
  console.log(a, b, c, d, e, f);
}
JS
printf 'export const legacy%s = (a, b, c, d, e, f) => a + b + c + d + e + f;\n' {1..25} >"$enforcing_repo/many.js"
git -C "$enforcing_repo" add lefthook.yml automation.json legacy.js many.js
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
  hook_out="$(cd "$dir" && lefthook run pre-commit --job standards-lint-js 2>&1)"
  assert_exit "$label: standards-lint-js passes clean files and an unchanged legacy complexity count" 0 "$?"
  assert_not_contains "$label: standards-lint-js applies the org rules" "$hook_out" 'suppressions/unused'

  printf '{\n\t"version": 1\n}\n' >"$dir/tabs.json"
  printf "export const quoted = 'single'\n" >"$dir/quotes.js"
  git -C "$dir" add tabs.json quotes.js
  (cd "$dir" && lefthook run pre-commit --job standards-format-js >/dev/null 2>&1)
  assert_exit "$label: standards-format-js succeeds without a repository Biome config" 0 "$?"
  assert_eq "$label: standards-format-js keeps 2-space JSON" "$two_space_json" "$(cat "$dir/two-space.json")"
  assert_eq "$label: standards-format-js turns tabs into 2 spaces" "$two_space_json" "$(cat "$dir/tabs.json")"
  assert_eq "$label: standards-format-js applies the org quote style" 'export const quoted = "single";' "$(cat "$dir/quotes.js")"

  printf 'console.log("debug");\n' >"$dir/bad.js"
  git -C "$dir" add bad.js
  hook_out="$(cd "$dir" && lefthook run pre-commit --job standards-lint-js 2>&1)"
  assert_exit "$label: standards-lint-js fails on an org rule violation" 1 "$?"
  assert_contains "$label: standards-lint-js names the org rule" "$hook_out" 'lint/suspicious/noConsole'
  git -C "$dir" rm -qf bad.js

  printf 'export const total = (a, b, c, d, e, f) => a + b + c + d + e + f;\n' >>"$dir/legacy.js"
  git -C "$dir" add legacy.js
  hook_out="$(cd "$dir" && lefthook run pre-commit --job standards-lint-js 2>&1)"
  assert_exit "$label: standards-lint-js fails when a legacy file gains a complexity finding" 1 "$?"
  assert_contains "$label: the complexity failure names the rule" "$hook_out" 'lint/complexity/useMaxParams'
  assert_contains "$label: the complexity failure names the file and counts" "$hook_out" 'legacy.js: complexity findings rose 1 -> 2'
  assert_not_contains "$label: the complexity failure reports no unrelated findings" "$hook_out" 'suppressions/unused'
}

check_enforced_biome_hooks 'main clone' "$enforcing_repo"
check_enforced_biome_hooks 'linked worktree' "$linked_worktree"

check_two_finding_rise() {
  local hook_out
  printf '{}\n' >"$enforcing_repo/biome-complexity.json"
  printf 'export const %s = (a, b, c, d, e, f) => a + b + c + d + e + f;\n' first second >"$enforcing_repo/two.js"
  git -C "$enforcing_repo" add two.js
  hook_out="$(cd "$enforcing_repo" && lefthook run pre-commit --job standards-lint-js 2>&1)"
  assert_exit 'standards-lint-js ignores a biome-complexity.json in the repository root' 1 "$?"
  assert_contains 'the complexity failure states the count that clears it' "$hook_out" \
    'two.js: complexity findings rose 0 -> 2. Fix functions flagged above until the count is at most 0.'
  assert_contains 'the complexity failure rules out exclusions and higher limits' "$hook_out" \
    'Not a fix: biome-ignore, raising the limit, excluding the file, turning the check off'
  rm "$enforcing_repo/biome-complexity.json"
  git -C "$enforcing_repo" rm -qf two.js
}
check_two_finding_rise

check_legacy_file_with_many_findings() {
  local hook_out
  git -C "$enforcing_repo" reset -q --hard
  git -C "$enforcing_repo" mv many.js moved.js
  hook_out="$(cd "$enforcing_repo" && lefthook run pre-commit --job standards-lint-js 2>&1)"
  assert_exit 'standards-lint-js accepts a renamed file whose complexity count did not rise' 0 "$?"

  printf 'export const brandNew = (a, b, c, d, e, f) => a + b + c + d + e + f;\n' >>"$enforcing_repo/moved.js"
  git -C "$enforcing_repo" add moved.js
  hook_out="$(cd "$enforcing_repo" && lefthook run pre-commit --job standards-lint-js 2>&1)"
  assert_exit 'standards-lint-js fails when a renamed file gains a complexity finding' 1 "$?"
  assert_contains 'the renamed file is compared with its old path' "$hook_out" 'moved.js: complexity findings rose 25 -> 26'
  assert_contains 'the complexity failure shows every finding' "$hook_out" 'const brandNew'
  git -C "$enforcing_repo" reset -q --hard
}
check_legacy_file_with_many_findings

check_biome_gate() {
  local label="$1" checks="$2" expected="$3" job hook_out hook_rc
  local unformatted='console.log( "debug" )'
  printf '{ "checks": %s }\n' "$checks" >"$enforcing_repo/automation.json"
  printf '%s\n' "$unformatted" >"$enforcing_repo/gate.js"
  git -C "$enforcing_repo" add gate.js
  for job in standards-lint-js standards-format-js; do
    hook_out="$(cd "$enforcing_repo" && lefthook run pre-commit --job "$job" 2>&1)"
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
}

check_biome_gate 'the languages leave out javascript' \
  '{ "languages": ["shell"], "staticAnalysis": { "mode": "enforcing" } }' runs
check_biome_gate 'static analysis is advisory' \
  '{ "languages": ["javascript"], "staticAnalysis": { "mode": "advisory" } }' skips
check_biome_gate 'static analysis has no mode' '{ "languages": ["javascript"] }' runs
check_biome_gate 'the shared Biome check is off' \
  '{ "staticAnalysis": { "mode": "enforcing" }, "runChecks": { "biome": false } }' skips
check_biome_gate 'Biome is turned off' \
  '{ "languages": ["javascript"], "staticAnalysis": { "mode": "enforcing", "tools": { "biome": { "enabled": false } } } }' skips
check_biome_gate 'Biome is advisory' \
  '{ "languages": ["javascript"], "staticAnalysis": { "mode": "enforcing", "tools": { "biome": { "mode": "advisory" } } } }' skips
check_biome_gate 'Biome alone is enforcing' \
  '{ "languages": ["javascript"], "staticAnalysis": { "mode": "advisory", "tools": { "biome": { "mode": "enforcing" } } } }' runs
check_biome_gate 'Biome is in auto mode' \
  '{ "languages": ["javascript"], "staticAnalysis": { "mode": "enforcing", "tools": { "biome": { "mode": "auto" } } } }' runs

printf '{ "checks": \n' >"$enforcing_repo/automation.json"
hook_out="$(cd "$enforcing_repo" && lefthook run pre-commit --job standards-lint-js 2>&1)"
assert_exit 'standards-lint-js fails when automation.json cannot be read' 1 "$?"
assert_contains 'standards-lint-js says how to fix an unreadable automation.json' "$hook_out" 'standards-lint-js: automation.json is empty, invalid JSON'

all_five="$work/all-five"
make_repo "$all_five"
cat >"$all_five/lefthook.yml" <<YAML
min_version: "2.0.5"
remotes:
  - git_url: $remote_repo
    configs:
      - components/lefthook/security.yaml
      - components/lefthook/format.yaml
      - components/lefthook/lint.yaml
      - components/lefthook/comment-lint.yaml
      - components/lefthook/guardrails.yaml
YAML
printf 'hello\n' >"$all_five/readme.txt"
git -C "$all_five" add readme.txt
(cd "$all_five" && lefthook install >/dev/null 2>&1)
assert_exit 'lefthook install fetches all 5 SRP remotes cleanly' 0 "$?"
(cd "$all_five" && lefthook run pre-commit --job standards-pre-commit-content >/dev/null 2>&1)
assert_exit 'standards-pre-commit-content passes on clean staged file' 0 "$?"
(cd "$all_five" && lefthook run pre-commit --job standards-comment-lint >/dev/null 2>&1)
assert_exit 'standards-comment-lint passes when comment_lint is off' 0 "$?"

git -C "$all_five" commit -q -m "feat: placeholder commit" --no-verify
id_out="$(cd "$all_five" && printf 'refs/heads/main %s refs/heads/main 0000000000000000000000000000000000000000\n' "$(git rev-parse HEAD)" |
  lefthook run pre-push --job standards-pre-push-identity 2>&1)"
assert_nonzero 'standards-pre-push-identity blocks placeholder make_repo identity' "$?"
assert_contains 'standards-pre-push-identity names the placeholder email' "$id_out" 't@example.local'
git -C "$all_five" config user.name "Jane Doe"
git -C "$all_five" config user.email "jane@melodic.software"
git -C "$all_five" commit -q --amend --reset-author --no-edit --no-verify
base_id="$(git -C "$all_five" rev-parse HEAD~1)"
(cd "$all_five" && printf 'refs/heads/main %s refs/heads/main %s\n' "$(git rev-parse HEAD)" "$base_id" |
  lefthook run pre-push --job standards-pre-push-identity >/dev/null 2>&1)
assert_exit 'standards-pre-push-identity passes a real author identity' 0 "$?"

default_repo="$work/default-secrets"
make_repo "$default_repo"
cat >"$default_repo/lefthook.yml" <<YAML
min_version: "2.0.5"
remotes:
  - git_url: $remote_repo
    configs:
      - components/lefthook/default.yaml
YAML
(cd "$default_repo" && lefthook install >/dev/null 2>&1)

check_default_refuses_secret() {
  local label="$1" file="$2" content="$3" fake_pat hook_out
  fake_pat="ghp_$(printf 'aB3%.0s' {1..12})"
  printf '%b\n' "${content/SECRET/"$fake_pat"}" >"$default_repo/$file"
  git -C "$default_repo" add "$file"
  hook_out="$(cd "$default_repo" && lefthook run pre-commit --job standards-pre-commit-content 2>&1)"
  assert_nonzero "default.yaml refuses a secret $label" "$?"
  assert_contains "default.yaml names the file with a secret $label" "$hook_out" "$file"
  git -C "$default_repo" rm -qf "$file"
}
check_default_refuses_secret 'in a file with a NUL byte' data.bin '\0token=SECRET'
check_default_refuses_secret 'in a lock file, which Gitleaks leaves out' package-lock.json '{"token": "SECRET"}'

sc_shims="$work/sc-shims"
mkdir -p "$sc_shims"
cat >"$sc_shims/shellcheck" <<SH
#!/usr/bin/env bash
printf '%s\n' "\$@" >>"$work/shellcheck.log"
SH
chmod +x "$sc_shims/shellcheck"

merge_repo="$work/merge-shell"
make_repo "$merge_repo"
base_branch="$(git -C "$merge_repo" branch --show-current)"
cat >"$merge_repo/lefthook.yml" <<YAML
min_version: "2.0.5"
remotes:
  - git_url: $remote_repo
    configs:
      - components/lefthook/lint.yaml
YAML
printf '#!/usr/bin/env bash\necho base\n' >"$merge_repo/conflict file.sh"
git -C "$merge_repo" add lefthook.yml 'conflict file.sh'
git -C "$merge_repo" commit -q -m "base"
git -C "$merge_repo" checkout -q -b feat
printf '#!/usr/bin/env bash\necho feat\n' >"$merge_repo/conflict file.sh"
git -C "$merge_repo" add 'conflict file.sh'
git -C "$merge_repo" commit -q -m "feat change"
git -C "$merge_repo" checkout -q "$base_branch"
printf '#!/usr/bin/env bash\necho from-main\n' >"$merge_repo/from main.sh"
printf '#!/usr/bin/env bash\necho main\n' >"$merge_repo/conflict file.sh"
git -C "$merge_repo" add 'from main.sh' 'conflict file.sh'
git -C "$merge_repo" commit -q -m "main changes"
git -C "$merge_repo" checkout -q feat
(cd "$merge_repo" && lefthook install >/dev/null 2>&1)

git -C "$merge_repo" merge --no-commit --no-ff "$base_branch" >/dev/null 2>&1 || true
git -C "$merge_repo" rev-parse -q --verify MERGE_HEAD >/dev/null 2>&1
assert_exit 'merge left MERGE_HEAD active' 0 "$?"
printf '#!/usr/bin/env bash\necho resolved\n' >"$merge_repo/conflict file.sh"
printf '#!/usr/bin/env bash\necho quoted\n' >"$merge_repo/say\"hi.sh"
git -C "$merge_repo" add 'conflict file.sh' 'from main.sh' 'say"hi.sh'
rm -f "$work/shellcheck.log"
(cd "$merge_repo" && PATH="$sc_shims:$PATH" lefthook run pre-commit --job standards-lint-shell >/dev/null 2>&1)
assert_exit 'standards-lint-shell succeeds on merge commit with resolved conflict' 0 "$?"
assert_file_exists 'shellcheck ran for conflict-resolved file' "$work/shellcheck.log"
assert_eq 'shellcheck linted conflict-resolved file with spaces' '1' "$(grep -Fxc 'conflict file.sh' "$work/shellcheck.log" || true)"
assert_eq 'shellcheck linted filename with double quote unescaped' '1' "$(grep -Fxc 'say"hi.sh' "$work/shellcheck.log" || true)"
assert_eq 'shellcheck skipped unchanged-from-main file during merge' '0' "$(grep -Fxc 'from main.sh' "$work/shellcheck.log" || true)"

git -C "$merge_repo" rm -qf -- 'say"hi.sh'
git -C "$merge_repo" checkout MERGE_HEAD -- 'conflict file.sh'
git -C "$merge_repo" add 'conflict file.sh'
rm -f "$work/shellcheck.log"
(cd "$merge_repo" && PATH="$sc_shims:$PATH" lefthook run pre-commit --job standards-lint-shell >/dev/null 2>&1)
assert_exit 'standards-lint-shell exits 0 when all merged shell files match MERGE_HEAD' 0 "$?"
assert_file_absent 'shellcheck not invoked when no staged shell file differs from MERGE_HEAD' "$work/shellcheck.log"

git -C "$merge_repo" merge --abort
printf '#!/usr/bin/env bash\necho normal\n' >"$merge_repo/normal file.sh"
git -C "$merge_repo" add 'normal file.sh'
rm -f "$work/shellcheck.log"
(cd "$merge_repo" && PATH="$sc_shims:$PATH" lefthook run pre-commit --job standards-lint-shell >/dev/null 2>&1)
assert_exit 'standards-lint-shell succeeds on normal non-merge commit' 0 "$?"
assert_eq 'shellcheck linted normal staged file with spaces' '1' "$(grep -Fxc 'normal file.sh' "$work/shellcheck.log" || true)"

batch_dir="$work/sc-batches"
mkdir -p "$batch_dir"
sc_batch_shims="$work/sc-batch-shims"
mkdir -p "$sc_batch_shims"
cat >"$sc_batch_shims/shellcheck" <<SH
#!/usr/bin/env bash
out="\$(mktemp "$batch_dir/batch.XXXXXX")"
printf '%s\n' "\$@" >"\$out"
for arg in "\$@"; do
  if [[ "\$arg" == "fail target.sh" ]]; then
    exit 1
  fi
done
SH
chmod +x "$sc_batch_shims/shellcheck"

batch_repo="$work/batch-shell"
make_repo "$batch_repo"
cat >"$batch_repo/lefthook.yml" <<YAML
min_version: "2.0.5"
remotes:
  - git_url: $remote_repo
    configs:
      - components/lefthook/lint.yaml
YAML
(cd "$batch_repo" && lefthook install >/dev/null 2>&1)
for i in 1 2 3 4 5 6 7 8; do
  printf '#!/usr/bin/env bash\necho %s\n' "$i" >"$batch_repo/script-$i.sh"
done
printf '#!/usr/bin/env bash\necho space\n' >"$batch_repo/with space.sh"
printf '#!/usr/bin/env bash\necho quote\n' >"$batch_repo/has\"quote.sh"
git -C "$batch_repo" add script-*.sh 'with space.sh' 'has"quote.sh'
(cd "$batch_repo" && PATH="$sc_batch_shims:$PATH" lefthook run pre-commit --job standards-lint-shell >/dev/null 2>&1)
assert_exit 'standards-lint-shell succeeds across parallel processes' 0 "$?"
batch_count="$(find "$batch_dir" -maxdepth 1 -name 'batch.*' | wc -l | tr -d ' ')"
assert_eq 'standards-lint-shell starts one process for each of 10 files' '10' "$batch_count"
combined_batches="$work/sc-combined.log"
cat "$batch_dir"/batch.* >"$combined_batches"
assert_eq 'parallel processes linted file with spaces once' '1' "$(grep -Fxc 'with space.sh' "$combined_batches" || true)"
assert_eq 'parallel processes linted file with double quote once' '1' "$(grep -Fxc 'has"quote.sh' "$combined_batches" || true)"
assert_eq 'parallel processes linted all 10 staged scripts' '10' "$(grep -Ec '^(script-[1-8]|with space|has"quote)\.sh$' "$combined_batches" || true)"

rm -f "$batch_dir"/batch.*
printf '#!/usr/bin/env bash\necho fail\n' >"$batch_repo/fail target.sh"
git -C "$batch_repo" add 'fail target.sh'
(cd "$batch_repo" && PATH="$sc_batch_shims:$PATH" lefthook run pre-commit --job standards-lint-shell >/dev/null 2>&1)
fail_rc="$?"
if [[ "$fail_rc" -eq 0 ]]; then
  fail 'standards-lint-shell propagated exit 0 despite a failing parallel process'
else
  pass 'standards-lint-shell propagates non-zero exit from a parallel process'
fi

extensionless_repo="$work/extensionless"
make_repo "$extensionless_repo"
mkdir -p "$extensionless_repo/evals/fixtures.d"
printf '#!/bin/sh\necho sh\n' | tee "$extensionless_repo/sh-tool" "$extensionless_repo/evals/fixtures.d/deep-tool" >"$extensionless_repo/template.tmpl"
cp "$extensionless_repo/sh-tool" "$extensionless_repo/evals/run.sh"
printf '#!/usr/bin/env bash\necho bash\n' >"$extensionless_repo/bash-tool"
printf '#!/usr/bin/env python3\nprint(1)\n' >"$extensionless_repo/python-tool"
ln -s sh-tool "$extensionless_repo/linked-tool"
extensionless_tools="$work/extensionless-tools"
mkdir -p "$extensionless_tools"
for tool in shellcheck shfmt; do
  cat >"$extensionless_tools/$tool" <<SH
#!/bin/sh
printf '%s\n' "\$@" >>"$work/$tool-extensionless.log"
SH
  chmod +x "$extensionless_tools/$tool"
done

check_extensionless_jobs() {
  local format_slice="$1" lint_slice="$2" pair slice job tool log
  cat >"$extensionless_repo/lefthook.yml" <<YAML
min_version: "2.0.5"
glob_matcher: doublestar
remotes:
  - git_url: $remote_repo
    configs:
      - components/lefthook/$format_slice.yaml
      - components/lefthook/$lint_slice.yaml
YAML
  git -C "$extensionless_repo" add .
  (cd "$extensionless_repo" && lefthook install >/dev/null 2>&1)
  for pair in "$format_slice:format-shell:shfmt" "$lint_slice:lint-shell:shellcheck"; do
    IFS=: read -r slice job tool <<<"$pair"
    log="$work/$tool-extensionless.log"
    rm -f "$log"
    (cd "$extensionless_repo" && PATH="$extensionless_tools:$PATH" lefthook run pre-commit --job "standards-$job-extensionless" >/dev/null 2>&1)
    assert_exit "$slice.yaml: standards-$job-extensionless succeeds" 0 "$?"
    assert_eq "$slice.yaml: standards-$job-extensionless checks only the sh and bash scripts" \
      $'bash-tool\nevals/fixtures.d/deep-tool\nsh-tool' "$(awk '/^-/ { files = $0 == "--"; next } files' "$log" | LC_ALL=C sort)"
    rm -f "$log"
    (cd "$extensionless_repo" && PATH="$extensionless_tools:$PATH" lefthook run pre-commit --tag "$tool" --file evals/run.sh --file template.tmpl >/dev/null 2>&1)
    assert_exit "$slice.yaml: the $tool jobs succeed without an extensionless file" 0 "$?"
    assert_eq "$slice.yaml: the $tool jobs start once, for the .sh file" 'evals/run.sh' "$(sed '/^-/d; /^gcc$/d; /shellcheckrc$/d' "$log")"
  done
}
check_extensionless_jobs format lint
check_extensionless_jobs format-grouped lint-grouped

grouped_repo="$work/grouped-piped"
make_repo "$grouped_repo"
cat >"$grouped_repo/lefthook.yml" <<YAML
min_version: "2.0.5"
remotes:
  - git_url: $remote_repo
    configs:
      - components/lefthook/security.yaml
      - components/lefthook/format-grouped.yaml
      - components/lefthook/lint-grouped.yaml
pre-commit:
  piped: true
  exclude_tags:
    - typos
YAML
printf 'hello\n' >"$grouped_repo/readme.txt"
git -C "$grouped_repo" add readme.txt
(cd "$grouped_repo" && lefthook install >/dev/null 2>&1)
assert_exit 'lefthook install fetches grouped SRP remotes cleanly' 0 "$?"
(cd "$grouped_repo" && lefthook validate >/dev/null 2>&1)
assert_exit 'lefthook validate accepts piped grouped remotes' 0 "$?"
rm -f "$work/gitleaks.log" "$work/editorconfig-checker.log"
(cd "$grouped_repo" && PATH="$shims:$PATH" lefthook run pre-commit >/dev/null 2>&1)
assert_exit 'lefthook run pre-commit succeeds with piped grouped remotes' 0 "$?"
assert_file_exists 'grouped piped run executed gitleaks' "$work/gitleaks.log"
assert_file_exists 'grouped piped run executed editorconfig-checker' "$work/editorconfig-checker.log"

default_repo="$work/default"
default_tools="$work/default-tools"
make_repo "$default_repo"
mkdir -p "$default_repo/repos" "$default_repo/captured" "$default_tools"
cat >"$default_tools/shfmt" <<'SH'
#!/usr/bin/env bash
sleep 0.3
sed -i.orig 's/\t/  /' "${@: -1}"
rm "${@: -1}.orig"
SH
cat >"$default_tools/shellcheck" <<'SH'
#!/usr/bin/env bash
! grep $'\t' "${@: -1}"
SH
cat >"$default_tools/markdownlint-cli2" <<SH
#!/usr/bin/env bash
printf '%s\n' "\$@" >"$work/markdownlint.log"
SH
chmod +x "$default_tools"/*

default_commit() {
  local excluded="$1" log
  cat >"$default_repo/lefthook.yml" <<YAML
min_version: "2.0.5"
glob_matcher: doublestar
remotes:
  - git_url: $remote_repo
    configs:
      - components/lefthook/default.yaml
pre-commit:
  parallel: true
  exclude_tags: [$excluded]
  exclude: ["captured/**"]
  jobs:
    - name: standards-pipeline
      group:
        jobs:
          - name: standards-format
            group:
              jobs:
                - name: standards-format-markdown
                  exclude:
                    - "repos/*.md"
                - name: standards-format-js
                  exclude:
                    - "generated/**"
YAML
  rm -f "$work"/{markdownlint,typos,gitleaks}.log
  printf 'line\n' | tee -a "$default_repo/notes.md" "$default_repo/captured/page.md" >>"$default_repo/repos/map.md"
  printf '#!/usr/bin/env bash\nif true; then\n\techo %s\nfi\n' "$RANDOM" >"$default_repo/tabs.sh"
  chmod +x "$default_repo/tabs.sh"
  git -C "$default_repo" add .
  (cd "$default_repo" && lefthook install >/dev/null 2>&1)
  log="$(PATH="$default_tools:$shims:$PATH" git -C "$default_repo" commit -m 'test: commit a script' 2>&1)"
  log="exit $?: $log"
  assert_contains "default.yaml formats before it lints under parallel: true, excluding [$excluded]" "$log" 'exit 0: '
  assert_eq "default.yaml commits the formatted script, excluding [$excluded]" \
    '  echo' "$(git -C "$default_repo" show HEAD:tabs.sh | grep -o '^[[:space:]]*echo')"
}

default_commit ''
js_exclude='.. | objects | select(.name? == "standards-format-js") | .exclude'
assert_eq 'a nested exclude leaves the job once, with its own body' \
  '["standards-format-markdown.sh",["repos/*.md"]]' \
  "$(cd "$default_repo" && lefthook dump --format json | jq -c '[.. | objects | select(.name? == "standards-format-markdown") | .script, .exclude]')"
assert_eq 'Lefthook keeps the shared exclude when lefthook.yml sets one for the same job, as the README says' \
  "$(cd "$work/validate-pipeline" && lefthook dump --format json | jq -c "$js_exclude")" \
  "$(cd "$default_repo" && lefthook dump --format json | jq -c "$js_exclude")"
assert_contains 'the markdown job reads a file outside the nested exclude' "$(cat "$work/markdownlint.log")" 'notes.md'
assert_not_contains 'the nested exclude skips a file' "$(cat "$work/markdownlint.log")" 'repos/map.md'
assert_not_contains 'a hook-level exclude reaches the nested jobs' "$(cat "$work/markdownlint.log" "$work/typos.log")" 'captured/page.md'
assert_file_exists 'the secret scan runs beside a hook-level exclude' "$work/gitleaks.log"
assert_file_exists 'the pipeline lint group runs typos' "$work/typos.log"
default_commit 'markdown, standards-typos'
assert_file_absent 'exclude_tags skips a nested job by tag' "$work/markdownlint.log"
assert_file_absent 'exclude_tags skips a nested job by name' "$work/typos.log"

write_lines() {
  seq "$2" >"$1"
}

run_line_cap() {
  (cd "$cap_repo" && lefthook run pre-commit --job standards-max-file-lines 2>&1)
}

cap_repo="$work/line-cap"
make_repo "$cap_repo"
cat >"$cap_repo/lefthook.yml" <<YAML
min_version: "2.0.5"
remotes:
  - git_url: $remote_repo
    configs:
      - components/lefthook/lint.yaml
YAML
write_lines "$cap_repo/near cap.txt" 990
write_lines "$cap_repo/old.txt" 1500
git -C "$cap_repo" add lefthook.yml 'near cap.txt' old.txt
git -C "$cap_repo" commit -q -m "base"
(cd "$cap_repo" && lefthook install >/dev/null 2>&1)

{ seq 1499 && echo edited; } >"$cap_repo/old.txt"
git -C "$cap_repo" add old.txt
cap_output="$(run_line_cap)"
assert_exit 'standards-max-file-lines passes a same-size edit of an old oversize file' 0 "$?"
assert_contains 'standards-max-file-lines names its base and count' "$cap_output" 'base: HEAD): 1 file(s) checked (0 excluded), 0 finding(s).'

write_lines "$cap_repo/near cap.txt" 1010
git -C "$cap_repo" add 'near cap.txt'
cap_output="$(run_line_cap)"
assert_nonzero 'standards-max-file-lines fails a file that crosses the cap' "$?"
assert_contains 'standards-max-file-lines locates the crossing file' "$cap_output" 'near cap.txt:1001: max-file-lines-exceeded: grew from 990 to 1010 lines'
assert_not_contains 'standards-max-file-lines leaves the old oversize file alone' "$cap_output" 'old.txt:'

sed 's/lint\.yaml/lint-grouped.yaml/' "$cap_repo/lefthook.yml" >"$cap_repo/lefthook-grouped.yml"
mv "$cap_repo/lefthook-grouped.yml" "$cap_repo/lefthook.yml"
cap_output="$(run_line_cap)"
assert_nonzero 'standards-max-file-lines fails a crossing file from the grouped slice' "$?"
assert_contains 'the grouped slice locates the crossing file' "$cap_output" 'near cap.txt:1001: max-file-lines-exceeded:'

no_node_path="$work/no-node"
mkdir -p "$no_node_path"
for tool in bash git printf tr sed; do
  ln -s "$(type -P "$tool")" "$no_node_path/$tool"
done
cap_script="$(find "$cap_repo/.git/info/lefthook-remotes" -name 'standards-max-file-lines.sh' | head -n 1)"
cap_output="$(cd "$cap_repo" && env -u AI_AGENT -u CLAUDECODE PATH="$no_node_path" "$no_node_path/bash" "$cap_script" old.txt 2>&1)"
assert_exit 'standards-max-file-lines lets a person commit without node' 0 "$?"
assert_contains 'standards-max-file-lines says it did not run without node' "$cap_output" 'NOTICE: node missing'
cap_output="$(cd "$cap_repo" && env CLAUDECODE=1 PATH="$no_node_path" "$no_node_path/bash" "$cap_script" old.txt 2>&1)"
assert_exit 'standards-max-file-lines fails an agent commit without node' 1 "$?"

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
  local dir="$1" job="$2"
  shift 2
  git -C "$dir" add -A
  (cd "$dir" && lefthook run pre-commit --job "$job" "$@" 2>&1)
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
  assert_exit "$label: the other org rules stay on" 1 "$?"
  assert_contains "$label: a rule that follows imports works" "$hook_out" 'lint/nursery/noFloatingPromises'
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

  printf "import { z } from 'z';\nimport { a } from 'a';\n\nconsole.log(a, z);\n" >"$dir/imports.js"
  run_biome_job "$dir" standards-format-js >/dev/null
  assert_exit "$label: standards-format-js succeeds with a repository Biome file" 0 "$?"
  assert_eq "$label: standards-format-js sorts imports and uses the org quote style" \
    $'import { a } from "a";\nimport { z } from "z";\n\nconsole.log(a, z);' "$(cat "$dir/imports.js")"

  git_dir="$(git -C "$dir" rev-parse --absolute-git-dir)"
  assert_eq "$label: no layered config is left behind" '' "$(find "$git_dir" -maxdepth 1 -name 'biome-hook.*')"
}
check_layered_biome_config 'main clone' "$layered_repo"
check_layered_biome_config 'linked worktree' "$layered_worktree"

check_declared_includes() {
  local label="$1" config="$2" reported="$3" ignored="$4" hook_out
  git -C "$layered_repo" reset -q --hard
  printf '{ "checks": {} }\n' >"$layered_repo/automation.json"
  mkdir -p "$layered_repo/src" "$layered_repo/other"
  printf 'console.log("debug");\n' | tee "$layered_repo/src/a.js" >"$layered_repo/other/b.js"
  printf '{ "files": { "includes": ["src/**"] } }\n' >"$layered_repo/shared.json"
  printf '%s\n' "$config" >"$layered_repo/biome.jsonc"
  hook_out="$(run_biome_job "$layered_repo" standards-lint-js)"
  assert_exit "$label: standards-lint-js reports the finding" 1 "$?"
  assert_contains "$label: $reported is checked" "$hook_out" "$reported:1:1 lint/suspicious/noConsole"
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

  printf '{ "checks": { "runChecks": { "biome": false } } }\n' >"$layered_repo/automation.json"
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

  printf '{ "checks": { "staticAnalysis": { "tools": { "biome": { "mode": "advisory" } } } } }\n' >"$layered_repo/automation.json"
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
  assert_contains 'standards-lint-js reports the finding of that worktree' "$hook_out" 'app.js:3:1 lint/suspicious/noConsole'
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
