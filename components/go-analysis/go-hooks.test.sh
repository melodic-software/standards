#!/usr/bin/env bash
set -uo pipefail
root="$(git rev-parse --show-toplevel)"
# shellcheck source=harness/shell/lib.sh
source "$root/harness/shell/lib.sh"
# shellcheck source=components/lefthook/lib/stated-fix-helpers.sh
source "$root/components/lefthook/lib/stated-fix-helpers.sh"

for tool in go golangci-lint jq node; do
  command -v "$tool" >/dev/null 2>&1 || skip_suite "$tool not installed"
done

work="$(mktemp -d)" || exit 2
trap 'rm -rf "$work"' EXIT
new_hook_consumer "$work"
mkdir "$work/tmp"
export TMPDIR="$work/tmp"
cp -R "$root/components/go-analysis" "$remote/components/"

module="$consumer/tools/app"
mkdir -p "$module/sums" "$module/other" "$module/old" "$module/windows"
printf 'module example.invalid/app\n\ngo 1.23\n' >"$module/go.mod"

write_sums() {
  printf 'package sums\n\nimport "os"\n\nfunc Add(a, b int) int {\n\treturn %s\n}\n\nfunc Clean(name string) error {\n\t%s\n}\n' \
    "$1" "$2" >"$module/sums/sums.go"
}
write_test() {
  printf 'package %s\n\nimport "testing"\n\nfunc Test%s(t *testing.T) {\n%b}\n' "$1" "$2" "$3" >"$module/$1/$1_test.go"
}

write_sums 'a + b' 'return os.Remove(name)'
write_test sums Add '\tif Add(1, 2) != 3 {\n\t\tt.Fatal("1 + 2 is not 3")\n\t}\n'
write_test other Broken '\tt.Fatal("this package is not staged")\n'
printf 'package old\n\nimport "os"\n\nfunc Old(name string) {\n\tos.Remove(name)\n}\n' >"$module/old/old.go"
printf '//go:build windows\n\npackage windows\n' >"$module/windows/only.go"
git -C "$consumer" add -A
git -C "$consumer" commit -q -m 'add a Go module'

staged=tools/app/sums/sums.go

expect_tests_fail() {
  local label="$1" expected="$2" out
  out="$(node "$root/components/preflight-providers/provider.mjs" check --repo "$consumer" --check go-test --file "$3")"
  assert_exit "$label is refused at a push" 1 "$?"
  assert_contains "$label is named at a push" "$out" "$expected"
}
expect_tests_pass() {
  local label="$1" out
  out="$(node "$root/components/preflight-providers/provider.mjs" check --repo "$consumer" --check go-test --file "$2")"
  assert_exit "$label passes at a push" 0 "$?"
  assert_eq "$label has no finding at a push" '[]' "$(jq -c .diagnostics <<<"$out")"
}

job=standards-go
assert_contains "$job says to change the code" "$(stated_text standards-go)" 'Change the code at each file:line above'
write_sums 'a + b' $'os.Remove(name)\n\treturn nil'
expect_job_fails 'a dropped error' "$staged:10:11: Error return value" "$job" "$staged"
write_sums 'a + b' 'return os.Remove(name)'
expect_stated_fix_passes 'a returned error' "$job" "$staged"
exec 8>"${TMPDIR:-/tmp}/golangci-lint.lock"
perl -MFcntl=:flock -e 'open(my $lock, ">&=", 8) or exit 2; flock($lock, LOCK_EX) or exit 1'
assert_exit 'the lock of golangci-lint is held' 0 "$?"
expect_stated_fix_passes 'a returned error while another golangci-lint runs' "$job" "$staged"
exec 8>&-

printf '\nfunc New() int {\n\treturn 1\n}\n' >>"$module/old/old.go"
expect_stated_fix_passes 'a finding that the last commit holds already' "$job" tools/app/old/old.go

write_sums 'a - b' 'return os.Remove(name)'
expect_stated_fix_passes 'a failing test, which only a push runs' "$job" "$staged"
expect_tests_fail 'a failing test' '1 + 2 is not 3' "$staged"
write_sums 'a + b' 'return os.Remove(name)'
expect_tests_pass 'correct code, with a failing test in another package' "$staged"

expect_stated_fix_passes 'a package for another operating system' "$job" tools/app/windows/only.go
printf 'package loose\n' >"$consumer/loose.go"
expect_stated_fix_passes 'a Go file outside every module' "$job" loose.go
expect_tests_pass 'a package for another operating system' tools/app/windows/only.go
expect_tests_pass 'a Go file outside every module' loose.go
expect_tests_fail 'a failing test in the package of a deleted file' 'this package is not staged' tools/app/other/gone.go
expect_tests_pass 'a deleted folder' tools/app/gone/gone.go

write_sums 'a + b' $'os.Remove(name)\n\treturn nil'
printf '{ "checks": { "staticAnalysis": { "tools": { "golangci": { "exclude": [{ "glob": "tools/**", "reason": "planted" }] } } } } }\n' >"$consumer/automation.json"
expect_job_fails 'an exclusion, which CI refuses too' 'tools.golangci.exclude is not allowed' "$job" "$staged"

printf '{ "checks": { "staticAnalysis": { "mode": "advisory" } } }\n' >"$consumer/automation.json"
git -C "$consumer" add automation.json
git -C "$consumer" commit -q -m 'linters only advise' automation.json
write_sums 'a - b' $'os.Remove(name)\n\treturn nil'
expect_tests_fail 'a failing test while the linters only advise' '1 + 2 is not 3' "$staged"
write_sums 'a + b' $'os.Remove(name)\n\treturn nil'
expect_stated_fix_passes 'a dropped error while the linters only advise' "$job" "$staged"

write_sums 'a - b' 'return os.Remove(name)'
printf '{ "checks": { "runChecks": { "goTest": { "enabled": false, "reason": "planted" } } } }\n' >"$consumer/automation.json"
expect_tests_pass 'a failing test where the repository switches go-test off' "$staged"
printf '{ "checks": {} }\n' >"$consumer/automation.json"
expect_tests_fail 'a failing test where the repository sets nothing' '1 + 2 is not 3' "$staged"

write_test other Hanging '\tselect {}\n'
cp -R "$root/components/preflight-providers" "$remote/components/"
jq '(.providers[] | select(.id == "go-test")).timeoutSeconds = 4' "$root/components/preflight-providers/manifest.json" \
  >"$remote/components/preflight-providers/manifest.json"
out="$(node --input-type=module -e '
const [provider, repoRoot] = process.argv.slice(1);
const { runGoTest } = await import(provider);
console.log(JSON.stringify(await runGoTest({ repoRoot, files: ["tools/app/other/other_test.go"], env: {} })));
' "$remote/components/preflight-providers/go-test.mjs" "$consumer")"
assert_contains 'a hanging test ends before the time limit of the check' "$out" 'test timed out after 3s'
assert_contains 'a hanging test is named' "$out" 'TestHanging'

write_sums 'a + b' 'return os.Remove(name)'
printf '%b\n' \
  'package sums' \
  '' \
  'import (' \
  '\t"os/exec"' \
  '\t"testing"' \
  ')' \
  '' \
  'func TestGit(t *testing.T) {' \
  '\tfolder := t.TempDir()' \
  '\tfor _, args := range [][]string{{"init", "-q"}, {"config", "test.leaked", "yes"}} {' \
  '\t\tcommand := exec.Command("git", args...)' \
  '\t\tcommand.Dir = folder' \
  '\t\tif err := command.Run(); err != nil {' \
  '\t\t\tt.Fatal(err)' \
  '\t\t}' \
  '\t}' \
  '}' >"$module/sums/git_test.go"
export GIT_DIR="$consumer/.git"
expect_tests_pass 'a test that runs git' "$staged"
unset GIT_DIR
assert_eq 'a test that runs git does not reach the repository of the hook' '' \
  "$(git -C "$consumer" config --get test.leaked)"

[[ $FAILED -eq 0 ]] || exit 1
