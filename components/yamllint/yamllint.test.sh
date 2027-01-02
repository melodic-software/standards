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
assert_nonzero 'yamllint rejects truthy yes and duplicate keys' "$?"
assert_contains 'yamllint reports truthy violation' "$lint_out" 'truthy'
assert_contains 'yamllint reports key-duplicates violation' "$lint_out" 'key-duplicates'
assert_not_contains 'yamllint leaves the layout to Biome' "$lint_out" 'indentation'

printf 'base: &base\n  a: 1\nother: 2\n' >"$tmp/anchor.yaml"
lint_out="$(yamllint -c "$cfg" "$tmp/anchor.yaml" 2>&1)"
assert_nonzero 'yamllint rejects an anchor that no alias uses' "$?"
assert_contains 'yamllint names the unused anchor' "$lint_out" 'found unused anchor "base"'
printf 'base: &base\n  a: 1\nother: *base\n' >"$tmp/anchor.yaml"
yamllint -c "$cfg" "$tmp/anchor.yaml" >/dev/null 2>&1
assert_exit 'yamllint accepts an anchor that an alias uses' 0 "$?"

[[ $FAILED -eq 0 ]] || exit 1
