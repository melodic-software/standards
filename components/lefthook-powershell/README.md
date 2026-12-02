# Lefthook PowerShell

Per-file PSScriptAnalyzer runner for repository check commands. This component
exports `lefthook.yml`, `psscriptanalyzer-staged.ps1` and
`psscriptanalyzer-target.ps1` as one atomic payload. The exported
`lefthook.yml` defines no job and stays only so a consumer's existing
`extends: .lefthook/powershell.yml` entry resolves; a consumer may delete both
the entry and the file in a repository-local pull request.

No Git hook runs the analyzer: the per-file process start cost 5.9 s median
(11.2 s on a 3,382-line file) against the 3 s limit on local hook jobs. The
same `Invoke-ScriptAnalyzer` run with the same `PSScriptAnalyzerSettings.psd1`
stays enforced by the shared `powershell-format-remote-lint` remote job in
`claude-code-plugins` and by each consumer's CI Analyze PowerShell lane.

The runner at `.lefthook/psscriptanalyzer-staged.ps1` reads
`PSScriptAnalyzerSettings.psd1` from the current working directory, so a caller
must run it from the repository root; from any other directory it analyzes
without settings. See the
[PowerShell ecosystem convention](../../docs/conventions/ecosystems/powershell.yaml)
for the check command.

The runner exists because nested cross-shell quoting is unreliable on Windows.
PSScriptAnalyzer policy remains owned by the `psscriptanalyzer` component; this
adapter only orchestrates isolated invocations. It launches one fresh
`pwsh -NoProfile -NonInteractive` worker per target, analyzes that target exactly
once, continues through later targets to report all failures, and treats every
analyzer engine/rule error as a failed run. No target is retried.

PSScriptAnalyzer 1.25.0 runs rules in parallel against a shared CommandInfo
cache, so a single file in a fresh process can intermittently throw a
`NullReferenceException` ([PowerShell/PSScriptAnalyzer#1867][3], [#1708][4]).
The per-target worker keeps one failure from masking other targets; it does
not prevent the race. Until the upstream fix ([#2206][5]) ships in a release,
remove the triggers: keep `PSUseCorrectCasing` disabled, and drop
`Export-ModuleMember` from a `.psm1` that exports every function and alias it
defines (without the call, a script module exports all its functions and
aliases). A module that hides private members keeps the call, or moves its
export list into a module manifest.

The focused `psscriptanalyzer-staged.test.ps1` regression supplies a fake
analyzer module to prove deterministic one-target/one-process isolation, then
repeatedly exercises the exact historical six-file shape and the current file
set against real PSScriptAnalyzer 1.25.0.

The process contract follows Microsoft's documented [`pwsh` `-NoProfile`,
`-NonInteractive`, and `-File` switches][1]. Each worker uses the documented
single-target [`Invoke-ScriptAnalyzer -Path ... -Settings ...` interface][2].

[1]: https://learn.microsoft.com/powershell/module/microsoft.powershell.core/about/about_pwsh
[2]: https://learn.microsoft.com/powershell/module/psscriptanalyzer/invoke-scriptanalyzer
[3]: https://github.com/PowerShell/PSScriptAnalyzer/issues/1867
[4]: https://github.com/PowerShell/PSScriptAnalyzer/issues/1708
[5]: https://github.com/PowerShell/PSScriptAnalyzer/pull/2206
