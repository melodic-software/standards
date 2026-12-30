#Requires -Version 7.6
using namespace System.Management.Automation.Language

[CmdletBinding()]
param(
    [Parameter(Mandatory, Position = 0)]
    [string]$RuleFolder,

    [Parameter(Position = 1)]
    [AllowEmptyString()]
    [string]$SettingsPath = '',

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

function Get-FormattingSetting {
    [CmdletBinding()]
    [OutputType([hashtable])]
    param(
        [Parameter(Mandatory)]
        [hashtable]$Ruleset
    )

    $configured = $Ruleset['Rules'] ?? @{}
    $excluded = @($Ruleset['ExcludeRules'])
    $formatting = @{ IncludeRules = @(); Rules = @{} }
    foreach ($rule in 'PSUseConsistentIndentation', 'PSUseConsistentWhitespace',
        'PSPlaceOpenBrace', 'PSPlaceCloseBrace') {
        if ($configured.ContainsKey($rule) -and $rule -notin $excluded) {
            $formatting.IncludeRules += $rule
            $formatting.Rules[$rule] = $configured[$rule]
        }
    }
    return $formatting
}

function Update-FileFormat {
    [CmdletBinding()]
    [OutputType([bool])]
    param(
        [Parameter(Mandatory)]
        [string]$Path,

        [Parameter(Mandatory)]
        [hashtable]$Formatting
    )

    $utf8 = [System.Text.UTF8Encoding]::new($false, $true)
    $reader = [System.IO.StreamReader]::new($Path, $utf8, $true)
    try {
        $text = $reader.ReadToEnd()
        $encoding = $reader.CurrentEncoding
    } finally {
        $reader.Dispose()
    }
    if (-not $text.Trim()) {
        return $false
    }
    $formatted = Invoke-Formatter -ScriptDefinition $text -Settings $Formatting -ErrorAction Stop
    if ($formatted -ceq $text) {
        return $false
    }
    [System.IO.File]::WriteAllText($Path, $formatted, $encoding)
    return $true
}

$formatting = $null
if ($SettingsPath) {
    $candidate = Get-FormattingSetting -Ruleset (Import-PowerShellDataFile -LiteralPath $SettingsPath)
    if ($candidate.IncludeRules.Count -gt 0) {
        $formatting = $candidate
    }
}

$reports = @(Get-ChildItem -LiteralPath (Join-Path $RuleFolder 'report') -Filter *.psm1 -File)
$rules = @(Get-ChildItem -LiteralPath $RuleFolder -Filter *.psm1 -File) + $reports
$rules = $rules.FullName
$measures = (Import-Module $rules -PassThru).ExportedFunctions.Values
$dependsOnInstalledModules = 'TypeNotFound', 'ModuleNotFoundDuringParse'

filter Get-Finding {
    $parseErrors = $null
    $ast = [Parser]::ParseFile($_, [ref]$null, [ref]$parseErrors)
    $hasSyntaxError = @($parseErrors | Where-Object ErrorId -NotIn $dependsOnInstalledModules).Count -gt 0
    if ($formatting -and -not $hasSyntaxError) {
        if (Update-FileFormat -Path $_ -Formatting $formatting) {
            $ast = [Parser]::ParseFile($_, [ref]$null, [ref]$null)
        }
    }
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
