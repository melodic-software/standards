# PSScriptAnalyzer

Strict cross-platform PowerShell 7.6+ policy for
[PSScriptAnalyzer](https://github.com/PowerShell/PSScriptAnalyzer). Microsoft
[no longer supports](https://learn.microsoft.com/powershell/scripting/install/powershell-support-lifecycle)
any older PowerShell 7 release. The exported
payload is the root-canonical
[`PSScriptAnalyzerSettings.psd1`](../../PSScriptAnalyzerSettings.psd1), where
the analyzer and editor integration discover it.

Execution lives in `ci-workflows`. The `psscriptanalyzer-staged` component
(`psscriptanalyzer-staged.ps1` / `psscriptanalyzer-target.ps1`) ships the
per-file runner to the repositories whose check command calls it; it runs no Git
hook. `fixtures/` and
`psscriptanalyzer.test.sh` prove the settings load and flag a named rule. CI
installs and imports exactly PSScriptAnalyzer 1.25.0; the local contract test
accepts 1.25.0 or newer so a developer's later installed version can exercise
the same fixtures.

`PSUseCorrectCasing` is deliberately not blocking while upstream issue
[#1708](https://github.com/PowerShell/PSScriptAnalyzer/issues/1708) documents a
reproducible `NullReferenceException` from `CommandInfo.get_Parameters`. The
policy does not mask analyzer errors with retries. Re-enable the rule only
after an official release resolves that issue and the pinned CI version is
upgraded with a clean-process regression test.

`psscriptanalyzer-staged.test.ps1` supplies a fake analyzer module to prove the
adapter invokes every target exactly once in a distinct process, continues
after an engine error, and fails the overall run. It then repeatedly
starts the exact historical six-file no-profile hook contract, followed by the
current staged set, against pinned PSScriptAnalyzer 1.25.0. This covers both the
`PSUseCorrectCasing` exclusion for issue #1708 and the intermittent CommandInfo
race (issue #1867), which a per-target worker contains but does not prevent.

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
