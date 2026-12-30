#!/usr/bin/env bash
set -uo pipefail
root="$(git rev-parse --show-toplevel)"
# shellcheck source=harness/shell/lib.sh
source "$root/harness/shell/lib.sh"

command -v go >/dev/null 2>&1 || skip_suite 'Go toolchain not installed'
command -v golangci-lint >/dev/null 2>&1 || skip_suite 'golangci-lint not installed'
command -v yq >/dev/null 2>&1 || skip_suite 'yq not installed'

go_version="$(go env GOVERSION)"
require_min_version Go "${go_version#go}" 1.23

config="$root/.golangci.yml"
out="$(golangci-lint config verify --config "$config" 2>&1)"
rc=$?
assert_exit 'golangci-lint accepts the v2 config' 0 "$rc"
assert_silent 'config verification has no diagnostics' "$out"

good="$root/components/go-analysis/fixtures/good"
bad_vet="$root/components/go-analysis/fixtures/bad/vet"
bad_analyzer="$root/components/go-analysis/fixtures/bad/analyzer"
bad_suppression_blanket="$root/components/go-analysis/fixtures/bad/suppression-blanket"
bad_suppression_reason="$root/components/go-analysis/fixtures/bad/suppression-reason"
bad_suppression_unused="$root/components/go-analysis/fixtures/bad/suppression-unused"

tmp="$(mktemp -d)" || exit 2
trap 'rm -rf "$tmp"' EXIT
lint_module() { (cd "$1" && golangci-lint run --config "${2:-$config}" ./... 2>&1); }

lint_module "$good" >/dev/null
rc=$?
assert_exit 'golangci-lint: good fixture and explained suppression pass' 0 "$rc"

out="$(lint_module "$bad_analyzer")"
rc=$?
assert_nonzero 'golangci-lint: analyzer violations fail' "$rc"
for linter in errcheck ineffassign staticcheck unused; do
  assert_contains "golangci-lint: $linter diagnostic is visible" "$out" "($linter)"
done

out="$(lint_module "$bad_vet")"
rc=$?
assert_nonzero 'golangci-lint: govet violation fails' "$rc"
assert_contains 'golangci-lint: govet diagnostic is visible' "$out" '(govet)'

out="$(lint_module "$bad_suppression_blanket")"
rc=$?
assert_nonzero 'nolintlint: blanket suppression fails' "$rc"
assert_contains 'nolintlint: blanket diagnostic is visible' "$out" '(nolintlint)'

out="$(lint_module "$bad_suppression_reason")"
rc=$?
assert_nonzero 'nolintlint: unexplained suppression fails' "$rc"
assert_contains 'nolintlint: explanation diagnostic is visible' "$out" '(nolintlint)'

out="$(lint_module "$bad_suppression_unused")"
rc=$?
assert_nonzero 'nolintlint: unused suppression fails' "$rc"
assert_contains 'nolintlint: unused diagnostic is visible' "$out" '(nolintlint)'

complexity_config="$root/components/go-analysis/golangci-complexity.yml"
bad_complexity="$root/components/go-analysis/fixtures/bad/complexity"
out="$(golangci-lint config verify --config "$complexity_config" 2>&1)"
rc=$?
assert_exit 'golangci-lint accepts the complexity/depguard v2 config' 0 "$rc"
assert_silent 'complexity config verification has no diagnostics' "$out"

without_added_linters="$(BASE="$config" yq '
  load(strenv(BASE)).linters.enable as $base
  | .linters.enable -= (.linters.enable - $base)
  | .linters.enable |= sort
  | .linters.settings |= pick($base)
  | sort_keys(..)
' "$complexity_config")"
base_rules="$(yq '.linters.enable |= sort | sort_keys(..)' "$config")"
if differences="$(diff <(printf '%s\n' "$without_added_linters") <(printf '%s\n' "$base_rules"))"; then
  pass 'the complexity config differs from .golangci.yml only by added linters and their settings'
else
  fail 'the complexity config differs from .golangci.yml only by added linters and their settings' \
    "The shared static-analysis check reads components/go-analysis/golangci-complexity.yml instead of .golangci.yml, so any other difference changes a base rule there. Fix: in golangci-complexity.yml, delete the lines marked < and add the lines marked >. Not a fix: changing .golangci.yml to match.
$differences"
fi

lint_module "$good" "$complexity_config" >/dev/null
rc=$?
assert_exit 'golangci-lint complexity config: good fixture passes, with a flat switch of 16 cases' 0 "$rc"

out="$(lint_module "$bad_complexity" "$complexity_config")"
rc=$?
assert_nonzero 'golangci-lint complexity config: gocognit, depguard and revive violations fail' "$rc"
assert_contains 'golangci-lint complexity config: gocognit diagnostic is visible' "$out" '(gocognit)'
assert_contains 'golangci-lint complexity config: depguard diagnostic is visible' "$out" '(depguard)'
assert_contains 'golangci-lint complexity config: depguard names root-cause replacement' "$out" 'Use os or io standard-library functions'
assert_contains 'golangci-lint complexity config: a function with six parameters is reported' "$out" 'violations.go:29:1: argument-limit'
assert_contains 'golangci-lint complexity config: a method with six parameters is reported' "$out" 'violations.go:35:1: argument-limit'

other_rules="$tmp/other-rules"
mkdir -p "$other_rules"
cat >"$other_rules/go.mod" <<'EOF'
module example.com/otherrules

go 1.23
EOF
printf 'package otherrules\n\n// UseMagicNumber breaks only rules that the shared configs leave off.\nfunc UseMagicNumber(a, b, c, d, e int) int {\n\treturn a + b + c + d + e + 42\n}\n\nfunc Undocumented() {}\n' >"$other_rules/other.go"
lint_module "$other_rules" "$complexity_config" >/dev/null
rc=$?
assert_exit 'golangci-complexity stays scoped (no mnd, no other revive rule)' 0 "$rc"

[[ $FAILED -eq 0 ]] || exit 1
