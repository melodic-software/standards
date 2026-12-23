# .NET analysis

Strict first-party .NET analysis delivered as a shared `eng/dotnet-analysis/` component:

- `Directory.Build.props` enables nullable analysis, SDK analyzers,
  `AnalysisMode=All` (enforcing cyclomatic complexity `CA1502`, maintainability
  index `CA1505`, and class coupling `CA1506` alongside correctness/security
  analyzers), build-time code style, warnings-as-errors, `NuGetAuditMode=all`,
  and NuGet lock files. Fix `CA1502`/`CA1505`/`CA1506` by extracting cohesive
  helpers or parameter objects per
  [`standards/review/code-quality.md`](../../standards/review/code-quality.md#parameter-and-model-shape)
  rather than suppressing warnings.
- `Directory.Build.targets` sets `ContinuousIntegrationBuild` for non-test CI
  builds, attaches `dotnet.tests.globalconfig` when `IsTestProject=true`, and
  (when `ManagePackageVersionsCentrally=true` after `Directory.Packages.props`
  is imported) registers unversioned analyzer `<PackageReference>` items
  (`SonarAnalyzer.CSharp`, `Microsoft.CodeAnalysis.BannedApiAnalyzers`,
  `Microsoft.VisualStudio.Threading.Analyzers`) plus `BannedSymbols.txt` (and
  any repo-local `BannedSymbols.txt`), avoiding duplicates if already declared.
- `dotnet.globalconfig` (`global_level = 50`) owns analyzer and code-style
  severities while leaving whitespace to `dotnet format`. It turns off `S1075`
  (hard-coded URI): every use found in the consuming repositories was a public
  address that is part of the program's identity, not a machine path or a setting.
- `dotnet.tests.globalconfig` (`global_level = 150`) layers test-project
  relaxations cleanly above `dotnet.globalconfig`.
- `BannedSymbols.txt` and `nuget.config` provide shared banned-API defaults and
  NuGet package source mapping.

Consumers import `eng/dotnet-analysis/Directory.Build.props` from their root
`Directory.Build.props`, import `eng/dotnet-analysis/Directory.Build.targets`
from their root `Directory.Build.targets`, and pin analyzer `<PackageVersion>`
entries in their root `Directory.Packages.props`. `TargetFramework` and
`LangVersion` stay project/runtime decisions.

The `dotnet-build` and `dotnet-format` actions in `ci-workflows` own execution.
Managed consumers do not edit the payload; a repository with an established
`Directory.Build.props` either imports the component intact or
[opts out](../../distribution/ESCAPE-HATCHES.md#opting-a-repository-out-of-a-managed-component)
and owns its complete .NET analysis policy locally.

`fixtures/` and `dotnet-analysis.test.sh` prove code-quality, code-style,
whitespace, System-first import ordering, and CPM analyzer evaluation in
`Directory.Build.targets`. Contract fixtures are not distributed.
