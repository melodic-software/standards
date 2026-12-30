#!/usr/bin/env bash
set -uo pipefail
root="$(git rev-parse --show-toplevel)"
# shellcheck source=harness/shell/lib.sh
source "$root/harness/shell/lib.sh"
# shellcheck source=components/lefthook/lib/stated-fix-helpers.sh
source "$root/components/lefthook/lib/stated-fix-helpers.sh"

for tool in go golangci-lint node; do
  command -v "$tool" >/dev/null 2>&1 || skip_suite "$tool not installed"
done

work="$(mktemp -d)" || exit 2
trap 'rm -rf "$work"' EXIT
new_hook_consumer "$work"
mkdir "$work/tmp"
export TMPDIR="$work/tmp"
cp -R "$root/components/go-analysis" "$remote/components/"

module="$consumer/tools/app"
mkdir -p "$module/sums" "$module/other" "$module/windows"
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
printf 'package other\n\nimport "os"\n\nfunc Old(name string) {\n\tos.Remove(name)\n}\n' >"$module/other/other.go"
printf '//go:build windows\n\npackage windows\n' >"$module/windows/only.go"
git -C "$consumer" add -A
git -C "$consumer" commit -q -m 'add a Go module'

staged=tools/app/sums/sums.go

lint_job=standards-golangci-lint
assert_contains "$lint_job says to change the code" "$(stated_text standards-golangci-lint)" 'Change the code at each file:line above'
write_sums 'a + b' $'os.Remove(name)\n\treturn nil'
expect_job_fails 'a dropped error' "$staged:10:11: Error return value" "$lint_job" "$staged"
write_sums 'a + b' 'return os.Remove(name)'
expect_stated_fix_passes 'a returned error' "$lint_job" "$staged"
exec 8>"${TMPDIR:-/tmp}/golangci-lint.lock"
perl -MFcntl=:flock -e 'open(my $lock, ">&=", 8) or exit 2; flock($lock, LOCK_EX) or exit 1'
expect_stated_fix_passes 'a returned error while another golangci-lint runs' "$lint_job" "$staged"
exec 8>&-

printf '\nfunc New() int {\n\treturn 1\n}\n' >>"$module/other/other.go"
expect_stated_fix_passes 'a finding that the last commit holds already' "$lint_job" tools/app/other/other.go

test_job=standards-go-test
assert_contains "$test_job says to correct the code" "$(stated_text standards-go-test)" 'Correct the code, or the test if its expectation is wrong'
write_sums 'a - b' 'return os.Remove(name)'
expect_job_fails 'a failing test' '1 + 2 is not 3' "$test_job" "$staged"
write_sums 'a + b' 'return os.Remove(name)'
expect_stated_fix_passes 'correct code, with a failing test in another package' "$test_job" "$staged"

for job in "$lint_job" "$test_job"; do
  expect_stated_fix_passes 'a package for another operating system' "$job" tools/app/windows/only.go
  expect_stated_fix_passes 'a Go file outside every module' "$job" loose.go
done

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
expect_stated_fix_passes 'a test that runs git' "$test_job" "$staged"
unset GIT_DIR
assert_eq 'a test that runs git does not reach the repository of the hook' '' \
  "$(git -C "$consumer" config --get test.leaked)"

[[ $FAILED -eq 0 ]] || exit 1
