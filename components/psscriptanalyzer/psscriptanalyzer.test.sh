#!/usr/bin/env bash
set -uo pipefail
root="$(git rev-parse --show-toplevel)"
# shellcheck source=harness/shell/lib.sh
source "$root/harness/shell/lib.sh"
# shellcheck source=components/lefthook/lib/stated-fix-helpers.sh
source "$root/components/lefthook/lib/stated-fix-helpers.sh"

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

rules="$root/components/psscriptanalyzer/rules"

run_rule() {
  PSSA_FILE="$(to_native "$1")" PSSA_RULE="$(to_native "$2")" \
    pwsh -NoProfile -NonInteractive -Command '
      Invoke-ScriptAnalyzer -Path $env:PSSA_FILE -CustomRulePath $env:PSSA_RULE -ErrorAction Stop |
        ForEach-Object { "$($_.Line) $($_.RuleName) $($_.Severity)" }
    '
}

check_rule() {
  local name="$1" module="$2" examples="$3" kind fixture expected
  for kind in good bad; do
    fixture="$root/components/psscriptanalyzer/fixtures/$kind/$examples.ps1.txt"
    cp "$fixture" "$tmp/$kind.ps1"
    expected="$(awk -v name="$name" '/# finding$/ { print NR, name, "Warning" }' "$fixture")"
    out="$(run_rule "$tmp/$kind.ps1" "$rules/$module.psm1")"
    rc=$?
    assert_exit "$kind examples of $name are analyzed" 0 "$rc"
    assert_eq "$kind examples give a $name warning on each marked line only" "$expected" "$out"
  done
}

check_rule PositiveConditionFirst PositiveConditionFirst NegatedConditions
check_rule UnnamedTimeout report/UnnamedTimeout UnnamedTimeout

check_stated_fix() {
  local job=standards-psscriptanalyzer file=check.ps1 hook_work="$tmp/hook"
  assert_contains "$job says to change the code" "$(stated_text standards-psscriptanalyzer)" \
    'Change the code at a file:line above as its message says, until each count is back to the number before'
  export GIT_CONFIG_GLOBAL="$tmp/gitconfig" GIT_CONFIG_NOSYSTEM=1
  mkdir -p "$hook_work"
  new_hook_consumer "$hook_work"
  printf '$ready = 1\nif (-not $ready) { '\''wait'\'' } else { '\''go'\'' }\n' >"$consumer/$file"
  expect_job_fails 'a negated condition' "$file:2: [PositiveConditionFirst]" "$job" "$file"
  assert_contains "$job gives the counts" "$out" "$file: [PositiveConditionFirst] 0 before, 1 now."
  printf '$ready = 1\nif ($ready) { '\''go'\'' } else { '\''wait'\'' }\n' >"$consumer/$file"
  expect_stated_fix_passes 'swapped branches' "$job" "$file"
}
check_stated_fix

[[ $FAILED -eq 0 ]] || exit 1
