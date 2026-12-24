#!/usr/bin/env bash
set -uo pipefail
root="$(git rev-parse --show-toplevel)"
# shellcheck source=harness/shell/lib.sh
source "$root/harness/shell/lib.sh"

cd "$root" || exit 1

cfg='.yamllint.yaml'
good='components/yamllint/fixtures/good/valid.yaml'
bad_src='components/yamllint/fixtures/bad/invalid.yaml.txt'

assert_file_exists 'root-canonical .yamllint.yaml exists' "$cfg"
assert_file_exists 'good YAML fixture exists' "$good"
assert_file_exists 'bad YAML fixture exists' "$bad_src"

out="$(node -e '
  const fs = require("node:fs");
  const { parse } = require("yaml");
  const doc = parse(fs.readFileSync(process.argv[1], "utf8"));
  if (doc.extends !== "default") throw new Error("expected extends: default");
  if (doc.rules?.indentation?.spaces !== 2) throw new Error("expected 2-space indentation");
  if (doc.rules?.truthy?.["check-keys"] !== false) throw new Error("expected truthy.check-keys: false");
' "$cfg" 2>&1)"
assert_exit '.yamllint.yaml satisfies baseline contract' 0 "$?"
assert_silent '.yamllint.yaml schema check produced no stderr' "$out"

if command -v yamllint >/dev/null 2>&1; then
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
fi

[[ $FAILED -eq 0 ]] || exit 1
