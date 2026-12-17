Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

$required = '1.25.0'
$have = Get-Module -ListAvailable PSScriptAnalyzer |
    Where-Object { $_.Version -eq [version]$required }
if (-not $have) {
    try {
        $installModuleParams = @{
            Name               = 'PSScriptAnalyzer'
            RequiredVersion    = $required
            Scope              = 'CurrentUser'
            Force              = $true
            SkipPublisherCheck = $true
            ErrorAction        = 'Stop'
        }
        Install-Module @installModuleParams
    } catch {
        $installResourceParams = @{
            Name            = 'PSScriptAnalyzer'
            Version         = $required
            Scope           = 'CurrentUser'
            TrustRepository = $true
            Reinstall       = $true
            ErrorAction     = 'Stop'
        }
        Install-PSResource @installResourceParams
    }
}
Import-Module PSScriptAnalyzer -RequiredVersion $required -ErrorAction Stop
Write-Output "PSScriptAnalyzer $((Get-Module PSScriptAnalyzer).Version) on pwsh $($PSVersionTable.PSVersion)"
