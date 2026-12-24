#Requires -Version 7.6
using namespace System.Management.Automation.Language

Set-StrictMode -Version 3.0

$script:NegatedOperator = '^(?:[CI](?:ne|not(?:contains|in|like|match))|IsNot)$'

function Get-InnerExpression {
    [CmdletBinding()]
    [OutputType([Ast])]
    param(
        [Parameter(Mandatory)]
        [Ast]$Node
    )

    while ($true) {
        if ($Node -is [PipelineAst] -and $Node.PipelineElements.Count -eq 1) {
            $Node = $Node.PipelineElements[0]
        } elseif ($Node -is [CommandExpressionAst]) {
            $Node = $Node.Expression
        } elseif ($Node -is [ParenExpressionAst]) {
            $Node = $Node.Pipeline
        } else {
            return $Node
        }
    }
}

function Test-NegatedCondition {
    [CmdletBinding()]
    [OutputType([bool])]
    param(
        [Parameter(Mandatory)]
        [Ast]$Condition
    )

    $expression = Get-InnerExpression -Node $Condition
    if ($expression -is [UnaryExpressionAst] -and $expression.TokenKind -in 'Not', 'Exclaim') {
        $inner = Get-InnerExpression -Node $expression.Child
        return -not ($inner -is [UnaryExpressionAst] -and $inner.TokenKind -in 'Not', 'Exclaim')
    }
    return $expression -is [BinaryExpressionAst] -and $expression.Operator -match $script:NegatedOperator
}

<#
.SYNOPSIS
    Reports a negated condition that has an else branch.
.DESCRIPTION
    The condition is negated and has an else branch. Remove the negation and swap the branches.
    An if without an else, a chain that goes on with elseif, and a condition with several parts pass.
.PARAMETER ScriptBlockAst
    The script block that PSScriptAnalyzer passes in, once for each script block in the file.
#>
function Measure-PositiveConditionFirst {
    [CmdletBinding()]
    [OutputType([Microsoft.Windows.PowerShell.ScriptAnalyzer.Generic.DiagnosticRecord])]
    param(
        [Parameter(Mandatory)]
        [ValidateNotNullOrEmpty()]
        [ScriptBlockAst]$ScriptBlockAst
    )

    $isNegatedBranch = {
        param($Node)
        ($Node -is [IfStatementAst] -and $Node.ElseClause -and
        (Test-NegatedCondition -Condition $Node.Clauses[-1].Item1)) -or
        ($Node -is [TernaryExpressionAst] -and (Test-NegatedCondition -Condition $Node.Condition))
    }
    foreach ($branch in $ScriptBlockAst.FindAll($isNegatedBranch, $false)) {
        [Microsoft.Windows.PowerShell.ScriptAnalyzer.Generic.DiagnosticRecord]@{
            Message  = 'The condition is negated and has an else branch. Remove the negation and swap the ' +
            'branches. Not safe for a list on the left of -ne: that filters the list.'
            Extent   = $branch.Extent
            RuleName = 'PositiveConditionFirst'
            Severity = 'Warning'
        }
    }
}

Export-ModuleMember -Function Measure-PositiveConditionFirst
