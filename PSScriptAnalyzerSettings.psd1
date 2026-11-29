
@{
    Severity = @('Error', 'Warning', 'Information')

    ExcludeRules = @(
        # pending-migration: off until claude-code-proxy, dotfiles and provisioning, which receive this file through
        # distribution/sync-manifest.yml, fix their hits: https://github.com/melodic-software/standards/issues/1201
        'PSUseShouldProcessForStateChangingFunctions'

        # outside-limit: PowerShell 7.4+ reads UTF-8 without a BOM, and .editorconfig sets charset utf-8:
        # https://learn.microsoft.com/powershell/module/microsoft.powershell.core/about/about_character_encoding
        'PSUseBOMForUnicodeEncodedFile'
    )

    Rules = @{
        PSPlaceOpenBrace = @{
            Enable             = $true
            OnSameLine         = $true
            NewLineAfter       = $true
            IgnoreOneLineBlock = $true
        }

        PSPlaceCloseBrace = @{
            Enable             = $true
            NewLineAfter       = $false
            IgnoreOneLineBlock = $true
            NoEmptyLineBefore  = $false
        }

        PSUseConsistentIndentation = @{
            Enable              = $true
            Kind                = 'space'
            PipelineIndentation = 'IncreaseIndentationForFirstPipeline'
            IndentationSize     = 4
        }

        PSUseConsistentWhitespace = @{
            Enable                                  = $true
            CheckInnerBrace                         = $true
            CheckOpenBrace                          = $true
            CheckOpenParen                          = $true
            CheckOperator                           = $true
            CheckPipe                               = $true
            CheckSeparator                          = $true
            # Multi-line hashtables may align their `=`, as this file does:
            # https://learn.microsoft.com/powershell/utility-modules/psscriptanalyzer/rules/useconsistentwhitespace
            IgnoreAssignmentOperatorInsideHashTable = $true
        }

        PSAvoidLongLines = @{
            Enable            = $true
            MaximumLineLength = 120
        }

        PSAvoidSemicolonsAsLineTerminators = @{
            Enable = $true
        }

        PSAvoidUsingCmdletAliases = @{
            Enable    = $true
            AllowList = @()
        }

        PSAvoidUsingDoubleQuotesForConstantString = @{
            Enable = $true
        }

        PSUseDeclaredVarsMoreThanAssignments = @{
            Enable = $true
        }

        PSAvoidExclaimOperator = @{
            Enable = $true
        }

        PSUseConsistentParametersKind = @{
            Enable         = $true
            ParametersKind = 'ParamBlock'
        }

        PSProvideCommentHelp = @{
            Enable                  = $true
            ExportedOnly            = $true
            BlockComment            = $true
            VSCodeSnippetCorrection = $false
            Placement               = 'begin'
        }
    }
}
