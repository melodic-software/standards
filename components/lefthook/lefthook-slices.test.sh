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

for srp_file in "$root"/components/lefthook/*.yaml; do
  assert_eq "${srp_file#"$root"/} declares no skip; the consumer owns that call" \
    '0' "$(grep -c '^ *skip:' "$srp_file" || true)"
done
[[ $FAILED -eq 0 ]] || exit 1
