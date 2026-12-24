# .NET analysis

Strict first-party .NET analysis, delivered to `eng/dotnet-analysis/` and one
`nuget.config` at the repository root:

- `Directory.Build.props` enables nullable analysis, the SDK analyzers with
  `AnalysisMode=All`, build-time code style, warnings-as-errors,
  `NuGetAuditMode=all`, and NuGet lock files. `AnalysisMode=All` does not enable
  the code-metrics rules (`CA1502`, `CA1505`, `CA1506`), so no build enforces
  them.
- `Directory.Build.targets` counts a project as a test project when
  `IsTestProject` or `IsTestingPlatformApplication` is `true`; xunit v3 sets only
  the second. It gives the compiler `dotnet.tests.globalconfig` in test projects
  and sets `ContinuousIntegrationBuild` in CI for all others.
  When `ManagePackageVersionsCentrally=true`, it adds the analyzer packages
  (`SonarAnalyzer.CSharp`, `Microsoft.CodeAnalysis.BannedApiAnalyzers`,
  `Microsoft.VisualStudio.Threading.Analyzers`) without a version, plus
  `BannedSymbols.txt` and any repository-local `BannedSymbols.txt`, and avoids
  duplicates.
- `dotnet.globalconfig` (`global_level = 50`) owns analyzer and code-style
  severities and leaves whitespace to `dotnet format`. It turns off
  [`S1075`](https://github.com/SonarSource/sonar-dotnet/blob/master/analyzers/rspec/cs/S1075.html)
  (hard-coded URI): every use found in the consuming repositories was a public
  address that is part of the program's identity, not a machine path or a setting.
- `dotnet.tests.globalconfig` (`global_level = 150`) turns off `CA1515` and
  `CA2007` for test projects, above `dotnet.globalconfig`. Every other rule
  applies to test code too.
- `BannedSymbols.txt` provides shared banned-API defaults.
- `nuget.config` makes nuget.org the only package and audit source, whatever the
  machine configures. NuGet reads it only
  [in the project folder or above it](https://learn.microsoft.com/nuget/consume-packages/configuring-nuget-behavior#config-file-locations-and-uses).

## Complexity

[`S3776`](https://github.com/SonarSource/sonar-dotnet/blob/master/analyzers/rspec/cs/S3776.html) reports a method whose
cognitive complexity is over 15, the default limit of the rule. It is a warning
that does not fail the build, because consuming repositories still have methods
over the limit. To fix one, extract a well-named method, return early, or replace
nested conditions with a pattern match. A higher limit, a suppression, or a split
into parts that make sense only together is not a fix.

## Adoption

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

`fixtures/` and `dotnet-analysis.test.sh` prove one diagnostic from the SDK and
from each analyzer package, the complexity limit, the two rules that are off and
four that stay on in an xunit v3 test project, the NuGet sources, whitespace, and
System-first import ordering. Contract fixtures are not distributed.
