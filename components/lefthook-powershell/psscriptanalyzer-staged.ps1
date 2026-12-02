#Requires -Version 7.4
<#
.SYNOPSIS
    PSScriptAnalyzer check over a list of PowerShell files, run by a repository's check command.
.DESCRIPTION
    Invoked as `pwsh -NoProfile -File <this> <files>`. A dedicated script (rather than an inline
    `-Command "..."`) keeps the invocation portable across the shells that spawn it on Windows,
    macOS, and Linux, where nested quoting of a complex inline command is fragile and breaks
    under their differing quoting rules.

    It resolves PSScriptAnalyzerSettings.psd1 from the working directory (the repo root, set by
    the check command's -WorkingDirectory) and passes it explicitly: Invoke-ScriptAnalyzer does
    not reliably auto-discover a root settings file when the analyzed path is in a subdirectory,
    so without this the consumer's ruleset would be silently ignored. Each target runs exactly
    once in its own fresh no-profile pwsh worker. PSScriptAnalyzer 1.25.0 runs rules in parallel
    against a shared cached CommandInfo, which intermittently throws a NullReferenceException on
    files that call Export-ModuleMember or when PSUseCorrectCasing is enabled
    (PowerShell/PSScriptAnalyzer#1867, #1708; fixed upstream in #2206).
    A fresh worker per target keeps one failure from masking other targets; it does not prevent the race.

    The PSScriptAnalyzer component owns the rules; this adapter only orchestrates isolated invocations.
    CI remains the authoritative gate; no Git hook runs this script.
.PARAMETER Files
    The PowerShell file paths to analyze.
#>
[CmdletBinding()]
param([Parameter(ValueFromRemainingArguments = $true)][string[]]$Files)

$targets = @($Files | Where-Object { $_ })
if (-not $targets) { return }

$settings = Join-Path $PWD 'PSScriptAnalyzerSettings.psd1'
$settingsPath = $null
if (Test-Path -LiteralPath $settings -PathType Leaf) {
    try {
        Import-PowerShellDataFile -LiteralPath $settings -ErrorAction Stop | Out-Null
    } catch {
        Write-Output "PSScriptAnalyzerSettings.psd1 could not be parsed: $($_.Exception.Message)"
        exit 1
    }
    $settingsPath = (Resolve-Path -LiteralPath $settings).Path
}

$worker = Join-Path $PSScriptRoot 'psscriptanalyzer-target.ps1'
if (-not (Test-Path -LiteralPath $worker -PathType Leaf)) {
    Write-Output "PSScriptAnalyzer isolated worker is missing: $worker"
    exit 1
}

$pwsh = [Environment]::ProcessPath
$failed = $false
foreach ($file in $targets) {
    $workerArguments = @(
        '-NoProfile'
        '-NonInteractive'
        '-File'
        $worker
        '-Target'
        $file
    )
    if ($settingsPath) {
        $workerArguments += @('-Settings', $settingsPath)
    }

    $output = & $pwsh @workerArguments 2>&1
    $workerExitCode = $LASTEXITCODE
    Write-Output $output
    if ($workerExitCode -ne 0) {
        $failed = $true
    }
}

if ($failed) {
    exit 1
}
