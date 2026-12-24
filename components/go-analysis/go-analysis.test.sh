#!/usr/bin/env bash
set -uo pipefail
root="$(git rev-parse --show-toplevel)"
# shellcheck source=harness/shell/lib.sh
source "$root/harness/shell/lib.sh"

command -v go >/dev/null 2>&1 || skip_suite 'Go toolchain not installed'
command -v gofmt >/dev/null 2>&1 || skip_suite 'gofmt not installed'
command -v golangci-lint >/dev/null 2>&1 || skip_suite 'golangci-lint not installed'
command -v yq >/dev/null 2>&1 || skip_suite 'yq not installed'

go_version="$(go env GOVERSION)"
require_min_version Go "${go_version#go}" 1.23

config="$root/.golangci.yml"
expected_config='version: "2"

linters:
  default: none
  enable:
    - errcheck
    - govet
    - ineffassign
    - nolintlint
    - staticcheck
    - unused
  settings:
    nolintlint:
      allow-unused: false
      require-explanation: true
      require-specific: true'
assert_eq 'golangci-lint config is the exact reviewed allowlist' \
  "$expected_config" "$(cat "$config")"

version_out="$(golangci-lint version 2>&1)"
rc=$?
assert_exit 'golangci-lint reports its version' 0 "$rc"
pinned_golangci="$(sed -n 's/^const GOLANGCI_LINT_VERSION = "\([0-9.]*\)";$/\1/p' "$root/.github/capabilities/ci-tools/install-tool.ts")"
if [[ -z "$pinned_golangci" ]]; then
  fail 'golangci-lint uses the approved release' \
    'could not read GOLANGCI_LINT_VERSION from .github/capabilities/ci-tools/install-tool.ts'
fi
installed_golangci=''
if [[ "$version_out" =~ version\ v?([0-9]+\.[0-9]+\.[0-9]+) ]]; then
  installed_golangci="${BASH_REMATCH[1]}"
fi
if [[ -n "$pinned_golangci" && "$installed_golangci" == "$pinned_golangci" ]]; then
  pass 'golangci-lint uses the approved release'
elif [[ -z "$installed_golangci" ]]; then
  fail 'golangci-lint uses the approved release' \
    "could not parse a version from: $version_out"
else
  fail 'golangci-lint uses the approved release' \
    "local golangci-lint $installed_golangci does not match the pinned $pinned_golangci; install the pinned version (CI installs $pinned_golangci)"
fi

out="$(golangci-lint config verify --config "$config" 2>&1)"
rc=$?
assert_exit 'golangci-lint accepts the v2 config' 0 "$rc"
assert_silent 'config verification has no diagnostics' "$out"

good="$root/components/go-analysis/fixtures/good"
bad_format_src="$root/components/go-analysis/fixtures/bad/format/violations.go.txt"
bad_tidy="$root/components/go-analysis/fixtures/bad/tidy"
bad_vet="$root/components/go-analysis/fixtures/bad/vet"
bad_analyzer="$root/components/go-analysis/fixtures/bad/analyzer"
bad_suppression_blanket="$root/components/go-analysis/fixtures/bad/suppression-blanket"
bad_suppression_reason="$root/components/go-analysis/fixtures/bad/suppression-reason"
bad_suppression_unused="$root/components/go-analysis/fixtures/bad/suppression-unused"

tmp="$(mktemp -d)" || exit 2
trap 'rm -rf "$tmp"' EXIT
cp "$bad_format_src" "$tmp/violations.go"
bad_format="$tmp/violations.go"

out="$(gofmt -l "$good")"
assert_silent 'gofmt: good fixture is formatted' "$out"

out="$(gofmt -l "$bad_format")"
assert_contains 'gofmt: bad fixture is reported' "$out" 'violations.go'

out="$(cd "$good" && go mod tidy -diff 2>&1)"
rc=$?
assert_exit 'go mod tidy -diff: good module is tidy' 0 "$rc"
assert_silent 'go mod tidy -diff: good module has no diff' "$out"

out="$(cd "$bad_tidy" && GOPROXY=off go mod tidy -diff 2>&1)"
rc=$?
assert_nonzero 'go mod tidy -diff: stale module metadata fails' "$rc"
assert_contains 'go mod tidy -diff: stale requirement is removed' "$out" 'example.com/unused'

(cd "$good" && go mod verify >/dev/null 2>&1)
rc=$?
assert_exit 'go mod verify: good module verifies' 0 "$rc"

(cd "$good" && go vet ./... >/dev/null 2>&1)
rc=$?
assert_exit 'go vet: good fixture passes' 0 "$rc"

out="$(cd "$bad_vet" && go vet ./... 2>&1)"
rc=$?
assert_nonzero 'go vet: suspicious Printf call fails' "$rc"
assert_contains 'go vet: Printf diagnostic is visible' "$out" 'format %d'

(cd "$good" && go test ./... >/dev/null 2>&1)
rc=$?
assert_exit 'go test: good fixture passes' 0 "$rc"

cc="$(go env CC)"
if [[ "$(go env CGO_ENABLED)" == 1 ]] && command -v "$cc" >/dev/null 2>&1; then
  (cd "$good" && go test -race ./... >/dev/null 2>&1)
  rc=$?
  assert_exit 'go test -race: good fixture passes on a supported host' 0 "$rc"
else
  skip_case 'go test -race requires cgo and the configured C compiler'
fi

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
assert_exit 'golangci-lint complexity config: good fixture passes' 0 "$rc"

out="$(lint_module "$bad_complexity" "$complexity_config")"
rc=$?
assert_nonzero 'golangci-lint complexity config: gocyclo and depguard violations fail' "$rc"
assert_contains 'golangci-lint complexity config: gocyclo diagnostic is visible' "$out" '(gocyclo)'
assert_contains 'golangci-lint complexity config: depguard diagnostic is visible' "$out" '(depguard)'
assert_contains 'golangci-lint complexity config: depguard names root-cause replacement' "$out" 'Use os or io standard-library functions'

strict_config="$root/components/go-analysis/golangci-strict.yaml"
out="$(golangci-lint config verify --config "$strict_config" 2>&1)"
rc=$?
assert_exit 'golangci-lint accepts the opt-in strict v2 config' 0 "$rc"
assert_silent 'strict config verification has no diagnostics' "$out"

lint_module "$good" "$strict_config" >/dev/null
rc=$?
assert_exit 'golangci-lint strict config: good fixture passes' 0 "$rc"

out="$(lint_module "$bad_complexity" "$strict_config")"
rc=$?
assert_nonzero 'golangci-lint strict config: violations fail' "$rc"
assert_contains 'golangci-lint strict config: gocyclo diagnostic is visible' "$out" '(gocyclo)'
assert_contains 'golangci-lint strict config: depguard diagnostic is visible' "$out" '(depguard)'

strict_only="$tmp/strict-only"
mkdir -p "$strict_only"
cat >"$strict_only/go.mod" <<'EOF'
module example.com/strictonly

go 1.23
EOF
printf 'package strictonly\n\n// ExceedLimits exercises strict-only mnd and revive argument-limit rules.\nfunc ExceedLimits(a, b, c, d, e, f int) int {\n\treturn a + b + c + d + e + f + 42\n}\n' >"$strict_only/strict.go"
lint_module "$strict_only" "$complexity_config" >/dev/null
rc=$?
assert_exit 'golangci-complexity stays scoped (does not fire strict-only mnd or revive)' 0 "$rc"

out="$(lint_module "$strict_only" "$strict_config")"
rc=$?
assert_nonzero 'golangci-strict rejects strict-only violations' "$rc"
assert_contains 'golangci-strict reports magic numbers (mnd)' "$out" '(mnd)'
assert_contains 'golangci-strict reports argument-limit (revive)' "$out" '(revive)'

[[ $FAILED -eq 0 ]] || exit 1
