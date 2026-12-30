#!/usr/bin/env bash
set -uo pipefail
root="$(git rev-parse --show-toplevel)"
# shellcheck source=harness/shell/lib.sh
source "$root/harness/shell/lib.sh"

command -v lefthook >/dev/null 2>&1 || skip_suite 'lefthook not installed'

work="$(mktemp -d)" || exit 2
trap 'rm -rf "$work"' EXIT

make_slices_repo() {
  make_repo "$1"
  cp "$root"/components/lefthook/*.yaml "$1/"
}

for slice in security pipeline comment-lint guardrails guardrails-hooks default lua native-extras; do
  file="$root/components/lefthook/$slice.yaml"
  assert_file_exists "components/lefthook/$slice.yaml exists" "$file"
  assert_eq "components/lefthook/$slice.yaml declares no top-level min_version/glob_matcher/assert_lefthook_installed" \
    '0' "$(grep -cE '^(min_version|glob_matcher|assert_lefthook_installed|output|colors):' "$file" || true)"

  repo="$work/validate-$slice"
  make_slices_repo "$repo"
  printf 'extends:\n  - %s.yaml\n' "$slice" >"$repo/lefthook.yml"
  (cd "$repo" && lefthook validate >/dev/null 2>&1)
  assert_exit "lefthook validate accepts components/lefthook/$slice.yaml" 0 "$?"
done

assert_contains 'standards-gitleaks.sh passes --redact' \
  "$(cat "$root/.lefthook/pre-commit/standards-gitleaks.sh")" '--redact'

assert_hook_script() {
  local script="$1" target="$root/.lefthook/$1"
  assert_file_exists ".lefthook/$script exists" "$target"
  if [[ -x "$target" ]]; then
    pass ".lefthook/$script is executable"
  else
    fail ".lefthook/$script is not executable" "$target"
  fi
}

assert_eq 'only lib/shared-hook.sh tells the shared hooks from a copy in a repository. Fix: start the script named here with the line that loads lib/shared-hook.sh, as standards-typos.sh does. Not a fix: a second copy of that check' \
  '' "$(cd "$root" && grep -lE 'lefthook-remotes|^src=' .lefthook/*/*.sh)"

while IFS= read -r script; do
  assert_hook_script "pre-commit/$script"
done < <(grep -hE '^\s*script:\s*' "$root"/components/lefthook/{security,pipeline,comment-lint,lua,native-extras}.yaml | awk '{print $2}' | sort -u)

for pair in \
  "commit-msg/standards-commit-msg-convention.sh" \
  "commit-msg/standards-commit-msg-refused-text.sh" \
  "pre-commit/standards-pre-commit-content.sh" \
  "pre-commit/standards-pre-commit-refused-text.sh" \
  "pre-commit/standards-pre-commit-worktree-guard.sh" \
  "pre-push/standards-pre-push-content.sh" \
  "pre-push/standards-pre-push-identity.sh" \
  "pre-push/standards-pre-push-preflight.sh"; do
  assert_hook_script "$pair"
done

for slice in security comment-lint guardrails guardrails-hooks native-extras; do
  assert_eq "$slice.yaml never sets stage_fixed" '0' \
    "$(grep -c 'stage_fixed:' "$root/components/lefthook/$slice.yaml" || true)"
done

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

single_slice_jobs="$(for slice in security comment-lint guardrails lua; do slice_jobs "$slice"; done | sort)"
assert_contains 'the slices security, comment-lint, guardrails and lua hold jobs' "$single_slice_jobs" 'standards-'
assert_eq 'security.yaml, comment-lint.yaml, guardrails.yaml and lua.yaml define each job as default.yaml does. Fix: give the jobs named here one body in both files. Not a fix: dropping a job from one file' \
  '' "$(differing_names "$single_slice_jobs" "$(comm -12 <(printf '%s\n' "$single_slice_jobs") <(slice_jobs default))")"
group_settings="$(printf '%s\t%s\n' \
  standards-format '{"name":"standards-format","group":{"parallel":true}}' \
  standards-lint '{"name":"standards-lint","tags":["lint"],"group":{"parallel":true}}' \
  standards-lint-unformatted '{"name":"standards-lint-unformatted","tags":["lint"],"group":{"parallel":true}}' \
  standards-pipeline '{"name":"standards-pipeline","group":{"piped":true}}')"
for slice in pipeline default; do
  assert_eq "$slice.yaml keeps the group settings: standards-pipeline is only piped, standards-format, standards-lint and standards-lint-unformatted run in parallel, and only the last two have a tag. Fix: in pipeline.yaml, remove the extra key from the group named here, or restore the missing one. Not a fix: an exclude or a glob on a group, which switches off every check in it" \
    '' "$(differing_names "$group_settings" "$(slice_groups "$slice" | grep -v '^standards-commit-msg')")"
done
for slice in guardrails guardrails-hooks default; do
  assert_eq "$slice.yaml keeps the group settings: standards-commit-msg only runs its jobs in parallel. Fix: remove the extra key from the group, or restore parallel: true. Not a fix: an exclude or a glob on the group, which switches off every check in it" \
    $'standards-commit-msg\t{"name":"standards-commit-msg","group":{"parallel":true}}' "$(slice_groups "$slice" | grep '^standards-commit-msg')"
done

pre_commit_job_names() {
  (cd "$1" && lefthook dump --format json) | jq -r '."pre-commit".jobs[] | recurse(.group.jobs[]?) | select(.group | not) | .name'
}

jobs_without_format_tag="$(cd "$work/validate-pipeline" && lefthook dump --format json |
  jq -r '.. | objects | select(.name? == "standards-format") | .group.jobs[] | select(.tags | index("format") | not) | .name')"
assert_eq 'exclude_tags: [format] skips every job of standards-format' '' "$jobs_without_format_tag"
assert_eq 'default.yaml runs no pre-commit job twice. Fix: keep the job named here in one of the slices that default.yaml extends. Not a fix: exclude_tags in a repository' \
  '' "$(pre_commit_job_names "$work/validate-default" | sort | uniq -d)"

file_types_of() { slice_jobs "$1" "$2" | cut -f2 | jq -r '.glob[]? | scan("\\w+")' | sort -u; }
formatted_types="$({ file_types_of default standards-format && file_types_of lua standards-format; } | sort -u)"
unformatted_types="$(file_types_of default standards-lint-unformatted)"
assert_contains 'standards-lint-unformatted holds jobs with a glob' "$unformatted_types" 'ps1'
assert_eq 'no formatter rewrites a file type that standards-lint-unformatted reads. Fix: move the job for the type named here to standards-lint, which waits for the formatters. Not a fix: a narrower glob' \
  '' "$(comm -12 <(printf '%s\n' "$formatted_types") <(printf '%s\n' "$unformatted_types"))"
assert_eq 'only jobs that read the Git index run without a glob in standards-lint-unformatted, because such a job also gets the files that a formatter rewrites. Fix: move the job named here to standards-lint. Not a fix: naming it in this test while it reads files from the working tree' \
  'standards-exec-bit standards-markdown-existence ' \
  "$(slice_jobs default standards-lint-unformatted | cut -f2 | jq -r 'select(.glob == null) | .name' | sort | tr '\n' ' ')"

check_hadolint_files() {
  local repo="$work/dockerfiles" file ran
  make_slices_repo "$repo"
  printf 'glob_matcher: doublestar\nsource_dir: hooks\nextends:\n  - pipeline.yaml\n' >"$repo/lefthook.yml"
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

for opt_in_job in standards-zizmor standards-lychee-offline; do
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
