#!/usr/bin/env bash
set -uo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=../lib/git-hooks-test-helpers.sh
source "$HERE/../lib/git-hooks-test-helpers.sh"
# shellcheck source=secret-patterns.sh
source "$HERE/secret-patterns.sh"

if ! python3 -c 'import tomllib' 2>/dev/null; then
  echo "SKIP: python3 with tomllib (3.11 or later) is not on PATH"
  exit 0
fi

rules="$(
  python3 - "$HERE/gitleaks-content.toml" <<'PY'
import sys
import tomllib

with open(sys.argv[1], "rb") as config:
    rules = tomllib.load(config)["rules"]
for rule in rules:
    if not rule["id"].startswith("path-"):
        pattern = rule["regex"].removeprefix("(?m)").replace("(?:", "(")
        print(rule["id"], rule["description"], pattern, sep="\t")
PY
)"
ids=() labels=() patterns=()
while IFS=$'\t' read -r id label pattern; do
  ids+=("$id")
  labels+=("$label")
  patterns+=("$pattern")
done <<<"$rules"

BOTH="gitleaks-content.toml and secret-patterns.sh in components/lefthook/guardrails"
expect "$BOTH hold the same number of secret patterns" "${#ids[@]}" "${#SECRET_PATTERNS[@]}"
expect "secret-patterns.sh has one label for each pattern" "${#SECRET_PATTERNS[@]}" "${#SECRET_LABELS[@]}"
for i in "${!ids[@]}"; do
  expect "$BOTH agree on ${ids[i]}" \
    "${labels[i]}: ${patterns[i]}" "${SECRET_LABELS[i]-no label}: ${SECRET_PATTERNS[i]-no pattern}"
done

echo "secret-patterns: $PASS passed, $FAIL failed"
((FAIL == 0)) && exit 0
echo "Fix: give both files the same rules, labels and patterns in the same order; in secret-patterns.sh, write (?: as ( and leave out a leading (?m). Not a fix: dropping a rule from both files, or changing this test." >&2
exit 1
