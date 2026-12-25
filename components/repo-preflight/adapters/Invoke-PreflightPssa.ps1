#Requires -Version 7.6

[CmdletBinding()]
param(
    [Parameter(Mandatory, Position = 0)]
    [string]$SettingsPath,

    [Parameter(Mandatory, Position = 1)]
    [string]$CustomRulePath,

    [Parameter(Mandatory, ValueFromRemainingArguments)]
    [string[]]$Paths
)

Set-StrictMode -Version 3.0
$ErrorActionPreference = 'Stop'

$analyzerMissingStatus = 3
try {
    Import-Module PSScriptAnalyzer -ErrorAction Stop
} catch [System.IO.FileNotFoundException] {
    exit $analyzerMissingStatus
} catch {
    exit $analyzerMissingStatus
}

$customRules = @(Get-ChildItem -LiteralPath $CustomRulePath -Filter '*.psm1' -File | ForEach-Object { $_.FullName })

$diagnostics = foreach ($target in $Paths) {
    $escaped = [WildcardPattern]::Escape($target)
    $results = if ($customRules.Count -gt 0) {
        Invoke-ScriptAnalyzer -Path $escaped -Settings $SettingsPath -CustomRulePath $customRules -IncludeDefaultRules
    } else {
        Invoke-ScriptAnalyzer -Path $escaped -Settings $SettingsPath
    }
    foreach ($item in $results) {
        @{
            file     = $target
            line     = $item.Line
            rule     = $item.RuleName
            severity = [string]$item.Severity
            message  = $item.Message
        }
    }
}

ConvertTo-Json -InputObject @($diagnostics) -Compress -EscapeHandling EscapeNonAscii
