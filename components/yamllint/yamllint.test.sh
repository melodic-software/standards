#!/usr/bin/env bash
set -uo pipefail
root="$(git rev-parse --show-toplevel)"
# shellcheck source=harness/shell/lib.sh
source "$root/harness/shell/lib.sh"

cd "$root" || exit 1

cfg='.yamllint.yaml'
good='components/yamllint/fixtures/good/valid.yaml'
bad_src='components/yamllint/fixtures/bad/invalid.yaml.txt'

command -v yamllint >/dev/null 2>&1 || skip_suite 'yamllint not on PATH'

tmp="$(mktemp -d)" || exit 2
trap 'rm -rf "$tmp"' EXIT
cp "$bad_src" "$tmp/invalid.yaml"

yamllint -c "$cfg" "$good" >/dev/null 2>&1
assert_exit 'yamllint accepts good YAML fixture' 0 "$?"

lint_out="$(yamllint -c "$cfg" "$tmp/invalid.yaml" 2>&1)"
assert_nonzero 'yamllint rejects truthy yes, duplicate keys, and bad indentation' "$?"
assert_contains 'yamllint reports truthy violation' "$lint_out" 'truthy'
assert_contains 'yamllint reports key-duplicates violation' "$lint_out" 'key-duplicates'
assert_contains 'yamllint reports indentation violation' "$lint_out" 'indentation'

[[ $FAILED -eq 0 ]] || exit 1
