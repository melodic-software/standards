# PSScriptAnalyzer

Strict cross-platform PowerShell 7.6+ policy for
[PSScriptAnalyzer](https://github.com/PowerShell/PSScriptAnalyzer). Microsoft
[no longer supports](https://learn.microsoft.com/powershell/scripting/install/powershell-support-lifecycle)
any older PowerShell 7 release. The settings are in the root
[`PSScriptAnalyzerSettings.psd1`](../../PSScriptAnalyzerSettings.psd1).

A repository needs no copy. CI, `gh preflight` and the commands in
[`powershell.org.yaml`](../../docs/conventions/ecosystems/powershell.org.yaml)
read this file when the repository has none. The VS Code extension looks in the
project folder by default, so `dotfiles` sets its
[`powershell.scriptAnalysis.settingsPath`](https://github.com/PowerShell/vscode-powershell/blob/main/package.json)
to this file in the clone of standards.

The runner is `Invoke-Pssa.ps1` in the
[`psscriptanalyzer` action of `ci-workflows`](https://github.com/melodic-software/ci-workflows/tree/main/.github/actions/psscriptanalyzer),
whose `analyzer-version` input holds the one analyzer version. The Git hook
`standards-psscriptanalyzer` checks up to 8 staged files against the four
formatting rules (`PSUseConsistentIndentation`, `PSUseConsistentWhitespace`,
`PSPlaceOpenBrace`, `PSPlaceCloseBrace`) via `Invoke-Formatter` and runs the
[custom rules](#custom-rule) in one `pwsh` process; commits touching more than
8 files defer formatting to pre-push and CI. To run every rule or auto-format
locally, use the `check-cmd` or `fix-cmd` in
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
PowerShell. CI and the [commit hook](../lefthook/README.md#same-verdict-as-ci) block increases
in a file’s finding count for each module directly in [`rules/`](rules/).

The hook also loads [`rules/report/`](rules/report/) for warnings such as
[`UnnamedTimeout`](rules/report/UnnamedTimeout.psm1). Keep the module name and
`RuleName` identical so the hook can recognize reports. CI loads only top-level modules.
