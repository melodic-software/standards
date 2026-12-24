#!/usr/bin/env bash
set -uo pipefail
root="$(git rev-parse --show-toplevel)"
# shellcheck source=harness/shell/lib.sh
source "$root/harness/shell/lib.sh"

settings="$root/PSScriptAnalyzerSettings.psd1"

command -v pwsh >/dev/null 2>&1 || skip_suite 'pwsh not installed'
pwsh -NoProfile -NonInteractive -Command \
  'if (Get-ScriptAnalyzerRule -Name PSUseConsistentParametersKind) { exit 0 } else { exit 1 }' \
  >/dev/null 2>&1 || skip_suite 'no installed PSScriptAnalyzer has the PSUseConsistentParametersKind rule'

to_native() { if command -v cygpath >/dev/null 2>&1; then cygpath -w "$1"; else printf '%s' "$1"; fi; }
settings_n="$(to_native "$settings")"

run_pssa() {
  PSSA_FILE="$(to_native "$1")" PSSA_SETTINGS="$settings_n" \
    pwsh -NoProfile -NonInteractive -Command '
      $findings = Invoke-ScriptAnalyzer -Path $env:PSSA_FILE -Settings $env:PSSA_SETTINGS
      $findings | ForEach-Object { $_.RuleName }
      if ($findings) { exit 1 } else { exit 0 }
    '
}

assert_eq 'PSScriptAnalyzerSettings.psd1 has no PSUseCorrectCasing entry, because that rule can crash the analyzer (https://github.com/PowerShell/PSScriptAnalyzer/issues/1708). Fix: delete the whole entry from Rules. Not a fix: keeping the entry with Enable = $false, or removing this test' 'False' \
  "$(PSSA_SETTINGS="$settings_n" pwsh -NoProfile -NonInteractive -Command \
    '(Import-PowerShellDataFile -LiteralPath $env:PSSA_SETTINGS).Rules.ContainsKey("PSUseCorrectCasing")')"

run_pssa "$root/components/psscriptanalyzer/fixtures/good/Clean.ps1" >/dev/null
rc=$?
assert_exit 'good fixture has no findings' 0 "$rc"

tmp="$(mktemp -d)" || exit 2
trap 'rm -rf "$tmp"' EXIT
cp "$root/components/psscriptanalyzer/fixtures/bad/Violations.ps1.txt" "$tmp/Violations.ps1"

out="$(run_pssa "$tmp/Violations.ps1")"
rc=$?
assert_exit 'bad fixture has findings' 1 "$rc"
assert_contains 'bad fixture flags the alias rule' "$out" 'PSAvoidUsingCmdletAliases'
assert_contains 'bad fixture flags the params-kind rule' "$out" 'PSUseConsistentParametersKind'

rule="$root/components/psscriptanalyzer/rules/PositiveConditionFirst.psm1"

run_rule() {
  PSSA_FILE="$(to_native "$1")" PSSA_RULE="$(to_native "$rule")" \
    pwsh -NoProfile -NonInteractive -Command '
      Invoke-ScriptAnalyzer -Path $env:PSSA_FILE -CustomRulePath $env:PSSA_RULE -ErrorAction Stop |
        ForEach-Object { "$($_.Line) $($_.RuleName)" }
    '
}

for kind in good bad; do
  fixture="$root/components/psscriptanalyzer/fixtures/$kind/NegatedConditions.ps1.txt"
  cp "$fixture" "$tmp/$kind.ps1"
  expected="$(awk '/# finding$/ { print NR " PositiveConditionFirst" }' "$fixture")"
  out="$(run_rule "$tmp/$kind.ps1")"
  rc=$?
  assert_exit "$kind examples of a negated condition are analyzed" 0 "$rc"
  assert_eq "$kind examples give a PositiveConditionFirst finding on each marked line only" "$expected" "$out"
done

[[ $FAILED -eq 0 ]] || exit 1
