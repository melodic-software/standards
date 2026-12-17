Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

$required = '1.25.0'
$have = Get-Module -ListAvailable PSScriptAnalyzer |
    Where-Object { $_.Version -eq [version]$required }
if (-not $have) {
    try {
        Install-Module PSScriptAnalyzer -RequiredVersion $required -Scope CurrentUser -Force -SkipPublisherCheck -ErrorAction Stop
    } catch {
        Install-PSResource PSScriptAnalyzer -Version $required -Scope CurrentUser -TrustRepository -Reinstall -ErrorAction Stop
    }
}
Import-Module PSScriptAnalyzer -RequiredVersion $required -ErrorAction Stop
Write-Output "PSScriptAnalyzer $((Get-Module PSScriptAnalyzer).Version) on pwsh $($PSVersionTable.PSVersion)"
