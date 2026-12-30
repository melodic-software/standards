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

remote="$work/remote"
make_standards_remote "$remote"
branch="$(git -C "$remote" branch --show-current)"

consumer="$work/consumer"
make_repo "$consumer"
sed -e "s|git_url: .*|git_url: $remote|" -e "s|ref: main|ref: $branch|" -e '/^assert_lefthook_installed:/d' \
  "$root/lefthook.yml" >"$consumer/lefthook.yml"
printf 'hello\n' >"$consumer/readme.txt"
git -C "$consumer" add -A
(cd "$consumer" && lefthook install >/dev/null 2>&1)
assert_exit 'the shared lefthook.yml installs in a repository without .lefthook/repository.yml' 0 "$?"

merged() { (cd "$consumer" && lefthook dump --format json) | jq -r "$1"; }
run_own_job() {
  (cd "$consumer" && lefthook run pre-commit --job own-check >/dev/null 2>&1)
  rc=$?
}
shared_jobs='[."pre-commit".jobs[] | recurse(.group.jobs[]?) | .name | select(startswith("standards-"))] | length'

shared_before="$(merged "$shared_jobs")"
assert_nonzero 'the shared jobs run without .lefthook/repository.yml' "$shared_before"

assert_eq 'the shared file leaves Git LFS out' 'true' "$(merged '.skip_lfs')"

mkdir -p "$consumer/.lefthook"
cat >"$consumer/.lefthook/repository.yml" <<'YAML'
skip_lfs: false
pre-commit:
  jobs:
    - name: own-check
      run: echo ran >own-check-ran; grep -q hello {staged_files}
    - name: standards-pipeline
      group:
        jobs:
          - name: standards-lint
            group:
              jobs:
                - name: standards-typos
                  exclude:
                    - "captures/**"
YAML
assert_eq 'the own file turns Git LFS on again' 'false' "$(merged '.skip_lfs // false')"
run_own_job
assert_exit 'a passing job of .lefthook/repository.yml passes' 0 "$rc"
assert_file_exists 'the job of .lefthook/repository.yml ran' "$consumer/own-check-ran"
assert_eq 'the shared jobs stay beside the own job' "$shared_before" "$(merged "$shared_jobs")"
assert_eq 'the own file adds an exclude to one shared job, which keeps its script' \
  'captures/** standards-typos.sh' \
  "$(merged '."pre-commit".jobs[] | recurse(.group.jobs[]?) | select(.name == "standards-typos") | "\(.exclude[0]) \(.script)"')"

printf 'goodbye\n' >"$consumer/readme.txt"
git -C "$consumer" add readme.txt
run_own_job
assert_nonzero 'a failing job of .lefthook/repository.yml stops the commit' "$rc"

printf 'pre-commit: [\n' >"$consumer/.lefthook/repository.yml"
run_own_job
assert_nonzero 'a .lefthook/repository.yml that is not valid YAML stops the commit' "$rc"
[[ $FAILED -eq 0 ]] || exit 1
