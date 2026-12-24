# PSScriptAnalyzer

Strict cross-platform PowerShell 7.6+ policy for
[PSScriptAnalyzer](https://github.com/PowerShell/PSScriptAnalyzer). Microsoft
[no longer supports](https://learn.microsoft.com/powershell/scripting/install/powershell-support-lifecycle)
any older PowerShell 7 release. The exported
payload is the root-canonical
[`PSScriptAnalyzerSettings.psd1`](../../PSScriptAnalyzerSettings.psd1), where
the analyzer and editor integration discover it.

This component syncs only the settings. The runner is `Invoke-Pssa.ps1` in the
[`psscriptanalyzer` action of `ci-workflows`](https://github.com/melodic-software/ci-workflows/tree/main/.github/actions/psscriptanalyzer),
whose `analyzer-version` input holds the one analyzer version. No Git hook runs it.
To run it locally, use the `check-cmd` or `fix-cmd` in
[`powershell.org.yaml`](../../docs/conventions/ecosystems/powershell.org.yaml).

`psscriptanalyzer.test.sh` proves with `fixtures/` that the settings load and flag
a named rule. It accepts any installed version that has the rules it tests.

`PSUseCorrectCasing` is deliberately not blocking while upstream issue
[#1708](https://github.com/PowerShell/PSScriptAnalyzer/issues/1708) documents a
reproducible `NullReferenceException` from `CommandInfo.get_Parameters`. The
policy does not mask analyzer errors with retries. Re-enable the rule only
after an official release resolves that issue and the action pins that release.

## Custom rule

[`rules/PositiveConditionFirst.psm1`](rules/PositiveConditionFirst.psm1) reports a
negated condition that has an else branch, as
[`standards/review/code-quality.md`](../../standards/review/code-quality.md#style)
describes. PSScriptAnalyzer has no such rule, and ast-grep does not read
PowerShell. The shared settings do not load it and `ci-workflows` does not pass it
yet, so it blocks nothing. Run it beside the shared settings with:

```powershell
Invoke-ScriptAnalyzer -Path . -Recurse -Settings PSScriptAnalyzerSettings.psd1 `
    -CustomRulePath components/psscriptanalyzer/rules/PositiveConditionFirst.psm1 -IncludeDefaultRules
```
