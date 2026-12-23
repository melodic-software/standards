#!/usr/bin/env bash
set -uo pipefail
root="$(git rev-parse --show-toplevel)"
# shellcheck source=harness/shell/lib.sh
source "$root/harness/shell/lib.sh"

cd "$root" || exit 1
config='.markdownlint-cli2.jsonc'

if [[ -x "$root/node_modules/.bin/markdownlint-cli2" ]]; then
  ml() { "$root/node_modules/.bin/markdownlint-cli2" "$@"; }
elif command -v markdownlint-cli2 >/dev/null 2>&1; then
  ml() { markdownlint-cli2 "$@"; }
else
  skip_suite 'markdownlint-cli2 not installed (run: npm ci)'
fi

ml --config "$config" components/markdownlint/fixtures/good/Clean.md >/dev/null 2>&1
rc=$?
assert_exit 'good fixture exits 0' 0 "$rc"

tmp="$(mktemp -d)" || exit 2
trap 'rm -rf "$tmp"' EXIT
cp components/markdownlint/fixtures/bad/Violations.md.txt "$tmp/Violations.md"

out="$(cd "$tmp" && ml --config "$root/$config" Violations.md 2>&1)"
rc=$?
assert_exit 'bad fixture exits 1' 1 "$rc"
assert_contains 'bad fixture flags list-bullet style (MD004)' "$out" 'MD004'
assert_contains 'bad fixture flags emphasis style (MD049)' "$out" 'MD049'
assert_contains 'bad fixture flags multiple top-level headings (MD025)' "$out" 'MD025'
assert_contains 'bad fixture flags emphasis used as heading (MD036)' "$out" 'MD036'
assert_contains 'bad fixture flags fenced code without language (MD040)' "$out" 'MD040'

[[ $FAILED -eq 0 ]] || exit 1
