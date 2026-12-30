#!/usr/bin/env bash
set -uo pipefail
root="$(git rev-parse --show-toplevel)"
# shellcheck source=harness/shell/lib.sh
source "$root/harness/shell/lib.sh"
# shellcheck source=components/lefthook/lib/stated-fix-helpers.sh
source "$root/components/lefthook/lib/stated-fix-helpers.sh"

for tool in complexipy node; do
  command -v "$tool" >/dev/null 2>&1 || skip_suite "$tool not installed"
done

work="$(mktemp -d)" || exit 2
trap 'rm -rf "$work"' EXIT
new_hook_consumer "$work"
cp -R "$root/components/complexipy" "$remote/components/"
job=standards-complexipy

write_function() {
  local file="$1" name="$2" branches="$3" number
  mkdir -p "$(dirname "$consumer/$file")"
  printf 'def %s(value):\n' "$name" >"$consumer/$file"
  for ((number = 1; number <= branches; number++)); do
    printf '    if value == %d:\n        return %d\n' "$number" "$number" >>"$consumer/$file"
  done
}
commit_all() {
  git -C "$consumer" add -A
  git -C "$consumer" commit -qm "$1"
}

assert_contains "$job says to extract a step" "$(stated_text standards-complexipy)" \
  'Move one cohesive step of each function that FAILS above into its own function'
write_function app.py choose 16
expect_job_fails 'a function with a score of 16 before the first commit' 'app.py:1 choose 16' "$job" app.py
commit_all 'an old function over the limit'

for file in new.py .github/scripts/new.py 'two words.py'; do
  write_function "$file" choose 16
  expect_job_fails "a new function with a score of 16 in $file" "$file:1 choose 16" "$job" "$file"
  write_function "$file" choose 15
  expect_stated_fix_passes "a score of 15 in $file" "$job" "$file"
done

{ printf 'LIMIT = 1\n\n\n' && cat "$consumer/app.py"; } >"$consumer/app.new"
mv "$consumer/app.new" "$consumer/app.py"
expect_stated_fix_passes 'an old function over the limit that the commit does not touch' "$job" app.py
write_function app.py choose 17
expect_job_fails 'an old function over the limit that gets worse' 'app.py:1 choose 17' "$job" app.py
write_function app.py choose 16

printf 'max-complexity-allowed = 99\n' >"$consumer/complexipy.toml"
write_function new.py choose 16
expect_job_fails 'a higher limit in the repository' 'new.py:1 choose 16' "$job" new.py
rm "$consumer/complexipy.toml"

printf 'def (:\n' >"$consumer/broken.py"
expect_job_fails 'a file that cannot be read' 'broken.py' "$job" broken.py

printf '{ "checks": { "staticAnalysis": { "tools": { "complexipy": { "exclude": [
  { "glob": "new.py", "reason": "a captured file" }] } } } } }\n' >"$consumer/automation.json"
expect_job_fails 'an exclusion that is not committed yet' 'new.py:1 choose 16' "$job" new.py
git -C "$consumer" add automation.json
git -C "$consumer" commit -qm 'exclude a captured file' -- automation.json
expect_stated_fix_passes 'an excluded file' "$job" new.py
assert_file_absent 'the hook leaves no cache in the repository' "$consumer/.complexipy_cache"

[[ $FAILED -eq 0 ]] || exit 1
