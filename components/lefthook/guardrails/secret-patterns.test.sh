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

BOTH="gitleaks-content.toml and secret-patterns.sh in components/lefthook/guardrails"
rows="$(python3 "$HERE/secret-rule-samples.py" "$HERE/gitleaks-content.toml")" || {
  echo "FAIL: the secret rules in components/lefthook/guardrails/gitleaks-content.toml could not be read, so nothing was compared. Fix the error above. Not a fix: removing the rule or changing this test to ignore it." >&2
  exit 1
}

needles_without_keyword() {
  local needle keyword found needles keywords
  IFS='|' read -ra needles <<<"$1"
  IFS='|' read -ra keywords <<<"$2"
  for needle in "${needles[@]}"; do
    found=0
    for keyword in "${keywords[@]}"; do
      [[ "${needle,,}" != *"$keyword"* ]] || found=1
    done
    ((found)) || printf '%s ' "$needle"
  done
}

skipped_by_prefilter() {
  local token
  for token in "$@"; do
    secrets::may_match "$token" || printf '%s ' "$token"
  done
}

ids=()
while IFS=$'\x1f' read -r id label pattern keywords joined_tokens; do
  i=${#ids[@]}
  ids+=("$id")
  IFS=$'\x1e' read -ra tokens <<<"$joined_tokens"
  expect "$BOTH agree on $id" "$label: $pattern" "${SECRET_LABELS[i]-no label}: ${SECRET_PATTERNS[i]-no pattern}"
  expect "each SECRET_NEEDLES part of $id in secret-patterns.sh contains a keyword of the rule in gitleaks-content.toml" "" \
    "$(needles_without_keyword "${SECRET_NEEDLES[i]-no needle}" "$keywords")"
  expect "SECRET_NEEDLES in secret-patterns.sh skips no $id token" "" "$(skipped_by_prefilter "${tokens[@]}")"
  expect "secret-patterns.sh reports a $id token as $label" yes \
    "$(grep -qF "$label (line 1)" < <(secrets::scan_text "${tokens[0]}") && echo yes || echo no)"
done <<<"$rows"

for kind in oat ort; do
  expect "secret-patterns.sh reports an Anthropic $kind token" "Anthropic OAuth Token (line 1)" \
    "$(secrets::scan_text "sk-ant-${kind}01-$(printf 'aB3_%.0s' {1..20})")"
done

expect "$BOTH hold the same number of secret patterns" "${#ids[@]}" "${#SECRET_PATTERNS[@]}"
expect "secret-patterns.sh has one label for each pattern" "${#SECRET_PATTERNS[@]}" "${#SECRET_LABELS[@]}"
expect "secret-patterns.sh has one SECRET_NEEDLES entry for each pattern" "${#SECRET_PATTERNS[@]}" "${#SECRET_NEEDLES[@]}"

echo "secret-patterns: $PASS passed, $FAIL failed"
((FAIL == 0)) && exit 0
echo "Fix: give both files the same rules, labels and patterns in the same order; in secret-patterns.sh, write (?: as ( and leave out a leading (?m). Give each rule a SECRET_NEEDLES entry in secret-patterns.sh and a lowercase keyword in gitleaks-content.toml: text that every match contains, or a scan skips the rule. Not a fix: dropping a rule from both files, or changing this test." >&2
exit 1
