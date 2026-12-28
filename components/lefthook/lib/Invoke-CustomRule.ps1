#Requires -Version 7.6
using namespace System.Management.Automation.Language

[CmdletBinding()]
param(
    [Parameter(Mandatory, Position = 0)]
    [string]$RuleFolder,

    [Parameter(Mandatory, ValueFromRemainingArguments)]
    [string[]]$File
)

Set-StrictMode -Version 3.0
$ErrorActionPreference = 'Stop'

$analyzerMissingStatus = 3
try {
    Import-Module PSScriptAnalyzer
} catch [System.IO.FileNotFoundException] {
    exit $analyzerMissingStatus
}

$reports = @(Get-ChildItem -LiteralPath (Join-Path $RuleFolder 'report') -Filter *.psm1 -File)
$rules = @(Get-ChildItem -LiteralPath $RuleFolder -Filter *.psm1 -File) + $reports
$rules = $rules.FullName
$measures = (Import-Module $rules -PassThru).ExportedFunctions.Values

filter Get-Finding {
    $ast = [Parser]::ParseFile($_, [ref]$null, [ref]$null)
    $canHoldSuppression = $ast.Extent.Text -match 'SuppressMessage'
    if ($canHoldSuppression) {
        Invoke-ScriptAnalyzer -Path ([WildcardPattern]::Escape($_)) -Settings @{} -CustomRulePath $rules |
            Where-Object Severity -NE ParseError
    } else {
        $ast.FindAll({ $args[0] -is [ScriptBlockAst] }, $true) | ForEach-Object {
            foreach ($measure in $measures) { & $measure -ScriptBlockAst $_ }
        }
    }
}

$findings = foreach ($path in $File) {
    $path | Get-Finding |
        ForEach-Object {
            @{
                file    = $path
                line    = $_.Line
                rule    = $_.RuleName
                message = $_.Message
                gate    = $reports.BaseName -contains $_.RuleName ? 'report' : 'new-only'
            }
        }
}
ConvertTo-Json -InputObject @($findings) -Compress -EscapeHandling EscapeNonAscii
